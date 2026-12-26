import type { CSSProperties, ReactElement } from "react"
import {
    forwardRef,
    useCallback,
    useEffect,
    useId,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react"
import type {
    CellEdit,
    CellValue,
    Selection,
    SortSpec,
    VoxSheetHandle,
    VoxSheetProps,
} from "./types"
import type { VisibleRow } from "./hooks/useChunks"
import { invalidationKeyOf, useChunks } from "./hooks/useChunks"
import { useEditBuffer } from "./hooks/useEditBuffer"
import {
    cellToClipboardText,
    defaultAlign,
    formatCellValue,
    numericValue,
    parseInputValue,
    toDateInputValue,
} from "./core/format"
import type { Rect } from "./core/range"
import { cellInRects, normalizeRect, normalizeRects, totalCellCount } from "./core/range"
import { buildCsv, buildTsv, parseTsv } from "./core/clipboard"
import { fillSeries } from "./core/series"
import { columnLetters, findDataEdge, nextCellInRect, todayIso } from "./core/navigate"
import { resolveIcons } from "./icons"
import { resolveLabels } from "./labels"
import { resolvePlatform, setPlatformTheme } from "./platform"
import "./styles.css"

const DENSITY: Record<
    NonNullable<VoxSheetProps["density"]>,
    { rowHeight: number; fontSize: number }
> = {
    compact: { rowHeight: 22, fontSize: 12 },
    normal: { rowHeight: 28, fontSize: 13 },
    comfortable: { rowHeight: 34, fontSize: 15 },
}

/** 行番号列（gutter）の既定/最小/最大幅と、自動フィット時に文字幅へ加える余白(px)。 */
const DEFAULT_ROW_HEADER_WIDTH = 52
const MIN_ROW_HEADER_WIDTH = 52
const MAX_ROW_HEADER_WIDTH = 120
const ROW_HEADER_PADDING = 18
const OVERSCAN = 8
const MIN_COL_WIDTH = 40
const MAX_AUTOFIT_WIDTH = 600
/** これを超えるセル数の操作（集計/ペースト/クリア等）は重いので抑止する（簡易ガード）。 */
const HEAVY_CELL_LIMIT = 100_000
/** コピー/エクスポートはこれを超えたら確認（confirm）、この 10 倍で強制打ち切り。 */
const LARGE_COPY_CONFIRM_LIMIT = 100_000
const HARD_CELL_LIMIT = 1_000_000
/**
 * 貼り付けで行追加を依頼したあと、行数が増えるのを待つ上限(ms)とポーリング間隔(ms)。
 * ホストは非同期（サーバ往復）で行を追加し、その結果が props/レスポンス経由で戻るため、
 * 「依頼 → 反映」の間を待ってから残りの行を貼る。
 */
const APPEND_WAIT_MS = 5000
const APPEND_POLL_MS = 50
/** ドラッグ中にビューポート端でオートスクロールを始める領域(px)と最大速度(px/イベント)。 */
const EDGE_SCROLL_ZONE = 24
const EDGE_SCROLL_MAX_SPEED = 32

/** 列見出しを「クリック」ではなく「ドラッグ」とみなす移動量(px)。 */
const COLUMN_DRAG_THRESHOLD = 5
/** 表示倍率の範囲・Ctrl+ホイール 1 段の幅・1 段とみなすホイール量(px)。 */
const MIN_ZOOM = 0.5
const MAX_ZOOM = 2
const ZOOM_STEP = 0.1
const ZOOM_WHEEL_DELTA = 50

const clampZoom = (zoom: number): number =>
    Number.isFinite(zoom) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) : 1

/** サーバ側描画では layout effect が警告になるため、ブラウザでだけ使う。 */
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect

type Cell = { row: number; col: number }

const cellToInput = (value: CellValue): string => (value === null ? "" : String(value))

// 行番号列の自動フィット用の軽量テキスト計測（共有 canvas を使い回す）。
// DOM/canvas 非対応環境（SSR 等）では 1 文字あたり fontSize*0.6 で概算する。
let sharedMeasureCanvas: HTMLCanvasElement | null = null
const measureNumberLabel = (label: string, fontSize: number): number => {
    const font = `${fontSize}px system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`
    if (typeof document !== "undefined") {
        if (!sharedMeasureCanvas) sharedMeasureCanvas = document.createElement("canvas")
        const ctx = sharedMeasureCanvas.getContext("2d")
        if (ctx) {
            ctx.font = font
            return ctx.measureText(label).width
        }
    }
    return label.length * fontSize * 0.6
}

/**
 * VoxSheet — DOM ベースの仮想スクロール対応スプレッドシート。
 * 連番列・選択・編集・オートフィル・ソート/フィルタのヘッダ UI を備える。
 */
const VoxSheetInner = (props: VoxSheetProps, ref: React.Ref<VoxSheetHandle>): ReactElement => {
    const {
        columns,
        totalRows,
        fetchRows,
        queryKey,
        density = "normal",
        zoom: zoomProp = 1,
        showColumnLetters = false,
        defaultColumnWidth = 120,
        autoRowHeaderWidth = true,
        frozenRows = 0,
        frozenColumns = 0,
        theme = "system",
        className,
        style,
        readOnly = false,
        sort = [],
        filters = [],
        search,
        searchHighlights,
        currentSearchHit,
        renderLoading,
        renderEmpty,
        labels: labelOverrides,
        icons: iconOverrides,
        platform: platformOverride,
        onSortChange,
        onFilterButtonClick,
        onColumnResize,
        onColumnRename,
        onAddColumn,
        onColumnReorder,
        onInsertColumn,
        onDeleteColumns,
        onHideColumns,
        onZoomChange,
        onCellChange,
        onDirtyChange,
        onAppendRow,
        onInsertRow,
        onDeleteRows,
        onAutoFill,
        onSelectionChange,
        onActiveCellChange,
        onSelectionStats,
        onCellKeyDown,
        onError,
    } = props

    const labels = useMemo(() => resolveLabels(labelOverrides), [labelOverrides])
    const icons = useMemo(() => resolveIcons(iconOverrides), [iconOverrides])
    const platform = useMemo(() => resolvePlatform(platformOverride), [platformOverride])

    // 内蔵トースト/モーダル（body 直下）へ明示テーマを伝える（system は media query 追従）。
    useEffect(() => {
        setPlatformTheme(theme === "system" ? null : theme)
    }, [theme])

    // 表示倍率。行の高さ・文字・列幅の「画面上の値」だけに掛け、記憶や通知は倍率 1 の値で行う。
    const zoom = clampZoom(zoomProp)
    const baseRowHeight = props.rowHeight ?? DENSITY[density].rowHeight
    const rowHeight = zoom === 1 ? baseRowHeight : Math.max(1, Math.round(baseRowHeight * zoom))
    const fontSize = Math.round(DENSITY[density].fontSize * zoom * 10) / 10

    // 行番号列（gutter）幅。明示指定 > 自動フィット（totalRows の桁数）> 固定既定。
    // corner / 各行の行番号セル / 列 X オフセット起点 / 横スクロール総幅 / frozen sticky /
    // CSS 変数 --vox-row-header-width のすべてがこの 1 値を参照するため、幅を変えても
    // ヘッダ行とデータ行のセル位置がずれない。totalRows 変化で自動再計算する。
    const rowHeaderWidth = useMemo(() => {
        if (typeof props.rowHeaderWidth === "number") {
            return Math.max(1, Math.round(props.rowHeaderWidth * zoom))
        }
        if (!autoRowHeaderWidth) return Math.round(DEFAULT_ROW_HEADER_WIDTH * zoom)
        const label = Math.max(0, Math.floor(totalRows)).toLocaleString()
        const width = Math.ceil(measureNumberLabel(label, fontSize) + ROW_HEADER_PADDING * zoom)
        return Math.round(
            Math.min(MAX_ROW_HEADER_WIDTH * zoom, Math.max(MIN_ROW_HEADER_WIDTH * zoom, width)),
        )
    }, [props.rowHeaderWidth, autoRowHeaderWidth, totalRows, fontSize, zoom])

    const rootRef = useRef<HTMLDivElement>(null)
    const bodyRef = useRef<HTMLDivElement>(null)
    const headerRef = useRef<HTMLDivElement>(null)
    const frozenRef = useRef<HTMLDivElement>(null)
    // 固定列にかかる選択枠を入れるレイヤ（本体／固定行バンド）。横スクロール量を
    // transform で打ち消し、sticky な固定列セルと枠がずれないようにする。
    const bodyFrozenOutlineRef = useRef<HTMLDivElement>(null)
    const bandFrozenOutlineRef = useRef<HTMLDivElement>(null)
    const syncFrozenOutlines = useCallback((scrollLeft: number) => {
        const shift = `translateX(${scrollLeft}px)`
        if (bodyFrozenOutlineRef.current) bodyFrozenOutlineRef.current.style.transform = shift
        if (bandFrozenOutlineRef.current) bandFrozenOutlineRef.current.style.transform = shift
    }, [])
    // 選択の変化など再レンダー後もレイヤ位置を合わせ直す（スクロール中は handleScroll が担当）。
    useEffect(() => {
        syncFrozenOutlines(bodyRef.current?.scrollLeft ?? 0)
    })
    const [scrollTop, setScrollTop] = useState(0)
    const [viewportHeight, setViewportHeight] = useState(600)
    const [scrollbarWidth, setScrollbarWidth] = useState(0)

    // 行の高さや倍率が変わっても、見ていた位置（先頭の行と横位置）を保つ。縮んだ直後の要素から
    // 読むと上限で切られた値になるため、最後のスクロール位置を控えておいて計算する。
    const lastScrollRef = useRef({ top: 0, left: 0 })
    const prevScaleRef = useRef({ rowHeight, zoom })
    useIsomorphicLayoutEffect(() => {
        const prev = prevScaleRef.current
        if (prev.rowHeight === rowHeight && prev.zoom === zoom) return
        prevScaleRef.current = { rowHeight, zoom }
        const el = bodyRef.current
        if (!el) return
        const { top, left } = lastScrollRef.current
        el.scrollTop = (top / prev.rowHeight) * rowHeight
        el.scrollLeft = (left / prev.zoom) * zoom
        lastScrollRef.current = { top: el.scrollTop, left: el.scrollLeft }
        setScrollTop(el.scrollTop)
    }, [rowHeight, zoom])

    // --- 列幅（列名キーで記憶し、リネーム後も引き継ぐ） ---
    // colWidths と記憶は倍率 1 のときの幅。画面上の幅は getColWidth で得る。
    const [colWidths, setColWidths] = useState<number[]>([])
    const widthMemoryRef = useRef<Map<string, number>>(new Map())
    const prevNamesRef = useRef<string[] | null>(null)
    useEffect(() => {
        const memory = widthMemoryRef.current
        const prev = prevNamesRef.current
        const names = columns.map((c) => c.name)
        if (prev && prev.length === columns.length) {
            const isReorder =
                prev.some((n, i) => n !== names[i]) &&
                [...prev].sort().join("\u0000") === [...names].sort().join("\u0000")
            if (isReorder) {
                // 列 D&D 並べ替え: 選択・アクティブセルは位置ベースなので、名前で追従させる。
                // 追従できない矩形（複数列に跨る範囲は並べ替えで非連続になりうる）は
                // 行全体選択のみ保持し、それ以外は破棄する。
                const newIndex = new Map(names.map((n, i) => [n, i]))
                const mapCol = (c: number): number | undefined => {
                    const name = prev[c]
                    return name === undefined ? undefined : newIndex.get(name)
                }
                setSelections((sels) =>
                    sels.flatMap((sel) => {
                        const isFullRow =
                            Math.min(sel.start.col, sel.end.col) === 0 &&
                            Math.max(sel.start.col, sel.end.col) === columns.length - 1
                        if (isFullRow) return [sel]
                        if (sel.start.col === sel.end.col) {
                            const c = mapCol(sel.start.col)
                            if (c === undefined) return []
                            return [
                                {
                                    start: { row: sel.start.row, col: c },
                                    end: { row: sel.end.row, col: c },
                                },
                            ]
                        }
                        return []
                    }),
                )
                setActiveCell((cell) => {
                    if (!cell) return cell
                    const c = mapCol(cell.col)
                    return c === undefined ? null : { row: cell.row, col: c }
                })
            } else {
                // リネーム: 記憶した列幅を新しい名前へ引き継ぐ。
                prev.forEach((oldName, i) => {
                    const newName = names[i]
                    if (newName && newName !== oldName && memory.has(oldName)) {
                        memory.set(newName, memory.get(oldName)!)
                        memory.delete(oldName)
                    }
                })
            }
        }
        prevNamesRef.current = names
        setColWidths(columns.map((c) => memory.get(c.name) ?? c.width ?? defaultColumnWidth))
    }, [columns, defaultColumnWidth])

    const getColWidth = useCallback(
        (i: number): number => {
            const width = colWidths[i] ?? columns[i]?.width ?? defaultColumnWidth
            return zoom === 1 ? width : Math.round(width * zoom)
        },
        [colWidths, columns, defaultColumnWidth, zoom],
    )
    // 行ヘッダ込みでの列 c の左端 px。選択枠オーバーレイの位置計算に使う。
    const colLeft = useCallback(
        (c: number): number => {
            let x = rowHeaderWidth
            for (let i = 0; i < c; i++) x += getColWidth(i)
            return x
        },
        [getColWidth, rowHeaderWidth],
    )
    /** 画面上の幅(px)を受け取り、倍率 1 の幅にして覚える。 */
    const applyColWidth = useCallback(
        (col: number, width: number) => {
            const w = Math.max(MIN_COL_WIDTH, Math.round(width / zoom))
            setColWidths((prev) => {
                const next = [...prev]
                next[col] = w
                return next
            })
            const name = columns[col]?.name
            if (name) widthMemoryRef.current.set(name, w)
            onColumnResize?.(col, w)
        },
        [columns, onColumnResize, zoom],
    )

    // --- ビューポート高さ＋縦スクロールバー幅の追従 ---
    // 計測は mount 時と ResizeObserver（リサイズ時）のみに限定する。
    // 毎レンダーで計測すると、高 DPI 環境で offsetWidth/clientWidth が 1px 揺れて
    // setState → 再レンダー → 再計測… の無限ループ（Maximum update depth）になりうる。
    // スクロールバー幅はヘッダ右端の padding に反映し、横スクロール時の列ズレを補正する。
    useEffect(() => {
        const el = bodyRef.current
        if (!el) return
        const measure = () => {
            setViewportHeight(el.clientHeight)
            setScrollbarWidth(el.offsetWidth - el.clientWidth)
        }
        measure()
        const observer = new ResizeObserver(() => measure())
        observer.observe(el)
        return () => observer.disconnect()
    }, [])

    // --- 可視範囲 ---
    // frozenRows（先頭 N 行の固定表示）: 先頭 N 行を本体スクロール外の「固定バンド」に描画し、
    // 本体はそれ以降の行 [frozenRows, total) だけをスクロール領域として扱う。
    // そのため行位置と取得範囲を bodyOffset（＝frozenRows）だけずらす。横スクロールのみ
    // バンドへ同期する（handleScroll で frozenRef.scrollLeft を追従）。
    const bodyOffset = Math.max(0, frozenRows)
    // ビューポートから必要な行範囲（＋オーバースキャンの余裕）を算出する。scrollTop=0 は
    // 本体先頭（＝行 bodyOffset）に対応するため、絶対行番号へ戻すよう bodyOffset を足す。
    // 総数が未確定でもまず取得できるよう、ここでは totalRows でクランプしない。
    // 実際の描画範囲は取得後に判明する total でクランプする（下の visibleEnd）。
    const desiredStart = bodyOffset + Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN)
    const desiredEnd = bodyOffset + Math.ceil((scrollTop + viewportHeight) / rowHeight) + OVERSCAN

    // --- データ取得（チャンク） ---
    const { rows, total, status, invalidate, retryFailed, fetchRange } = useChunks({
        fetchRows,
        totalRows,
        columns,
        sort,
        filters,
        search,
        queryKey,
        frozenRows,
        startRow: desiredStart,
        endRow: desiredEnd,
        onError,
    })

    // 実際に固定する行数（総数を超えないようクランプ）。total は respTotal ?? totalRows で
    // 常に確定値のため、0 件なら固定バンドも出さない。
    const frozenCount = Math.max(0, Math.min(frozenRows, total))
    // 描画範囲は「ビューポートの要求」と「判明している総数」の小さい方。固定行は本体に出さない
    // ため下限を bodyOffset にクランプする。
    // total はレスポンスの FetchResult.total で自己更新されるため、ホストが
    // totalRows を更新しなくても初回取得後に正しい行数まで広がる。
    const visibleStart = Math.min(desiredStart, Math.max(bodyOffset, total - 1))
    const visibleEnd = Math.min(total, desiredEnd)

    // 非同期処理（貼り付け時の行追加待ち）から最新の総行数を見るためのミラー。
    const totalRef = useRef(total)
    useEffect(() => {
        totalRef.current = total
    }, [total])

    /**
     * ホストが行を追加して総行数が needed 以上になるまで待つ。
     * 増えないまま上限に達したら、そのときの総行数を返す（呼び出し側ではみ出し分を切る）。
     */
    const waitForTotal = useCallback((needed: number): Promise<number> => {
        if (totalRef.current >= needed) return Promise.resolve(totalRef.current)
        return new Promise((resolve) => {
            const startedAt = Date.now()
            const timer = window.setInterval(() => {
                if (totalRef.current >= needed || Date.now() - startedAt > APPEND_WAIT_MS) {
                    window.clearInterval(timer)
                    resolve(totalRef.current)
                }
            }, APPEND_POLL_MS)
        })
    }, [])

    // --- ローカル編集レイヤー ---
    const editBuffer = useEditBuffer({ onCellChange, onDirtyChange })

    // ローカル編集は「表示行 index」キーで保持しているため、ソート/フィルタ/検索/列構成/
    // queryKey が変わって結果セットが差し替わると、同じ index が別レコードを指してしまう
    //（別レコードへの誤表示・誤コミット＝データ破壊の原因）。結果セットが変わる無効化の
    // タイミングで編集と Undo/Redo を破棄する。破棄したくないホストは、dirty 中の
    // クエリ変更を UI 側で確認/抑止する（デモ参照）。
    const editInvalidationKey = useMemo(
        () => invalidationKeyOf(columns, sort, filters, search, queryKey),
        [columns, sort, filters, search, queryKey],
    )
    const prevEditKeyRef = useRef<string | null>(null)
    useEffect(() => {
        if (prevEditKeyRef.current !== null && prevEditKeyRef.current !== editInvalidationKey) {
            editBuffer.clear()
            // 開いたままのエディタは、結果セットが入れ替わると別レコードの上に残ってしまう。
            // そのまま確定すると誤ったレコードへ書き込むので閉じる。
            editingCellRef.current = null
            setEditingCell(null)
        }
        prevEditKeyRef.current = editInvalidationKey
    }, [editInvalidationKey, editBuffer])

    const getBaseValue = useCallback(
        (r: number, c: number): CellValue => rows.get(r)?.values[c] ?? null,
        [rows],
    )
    const getRawValue = useCallback(
        (r: number, c: number): CellValue => {
            const edited = editBuffer.getEditedValue(r, c)
            return edited !== undefined ? edited : getBaseValue(r, c)
        },
        [editBuffer, getBaseValue],
    )
    const getCellText = useCallback(
        (r: number, c: number): string => {
            const col = columns[c]
            if (!col) return ""
            return formatCellValue(getRawValue(r, c), col, r)
        },
        [columns, getRawValue],
    )
    const applyEdits = useCallback(
        // 未取得（キャッシュ外）の行は元の値が分からない。そのまま null を元値として
        // 記録すると Undo でセルが空になってしまうため、編集バッファ側に伝える。
        (edits: CellEdit[]) => editBuffer.applyEdits(edits, getBaseValue, (r) => rows.has(r)),
        [editBuffer, getBaseValue, rows],
    )

    // --- 選択 ---
    const [selections, setSelections] = useState<Selection[]>([])
    const [activeCell, setActiveCell] = useState<Cell | null>(null)
    const selRects = useMemo(() => normalizeRects(selections), [selections])
    const selMin = selRects.length > 0 ? selRects[selRects.length - 1]! : null
    const activeRange = selections.length > 0 ? selections[selections.length - 1]! : null

    const setSelection = useCallback((sel: Selection | null) => {
        setSelections(sel ? [sel] : [])
    }, [])
    const updateActiveSelection = useCallback((sel: Selection) => {
        setSelections((prev) => (prev.length > 0 ? [...prev.slice(0, -1), sel] : [sel]))
    }, [])
    // いまのセルの通知。同じ位置を選び直しただけでは呼ばない。
    const notifiedActiveRef = useRef<Cell | null>(null)
    useEffect(() => {
        const prev = notifiedActiveRef.current
        if (prev?.row === activeCell?.row && prev?.col === activeCell?.col) return
        notifiedActiveRef.current = activeCell
        onActiveCellChange?.(activeCell ? { ...activeCell } : null)
    }, [activeCell, onActiveCellChange])

    const addSelection = useCallback((sel: Selection) => {
        setSelections((prev) => [...prev, sel])
    }, [])

    const isDraggingRef = useRef(false)
    const isRowDraggingRef = useRef(false)
    const isColDraggingRef = useRef(false)
    const rowAnchorRef = useRef<number | null>(null)
    const colAnchorRef = useRef<number | null>(null)

    // --- 編集状態 ---
    const [editingCell, setEditingCell] = useState<Cell | null>(null)
    // state と同期するミラー。コミット直後に blur 等で二重コミットが同期発火しても、
    // state の反映を待たずに「編集セッション終了」を判定できるようにする。
    const editingCellRef = useRef<Cell | null>(null)
    const [editValue, setEditValue] = useState("")
    const editInputRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null>(
        null,
    )
    // エディタを開いたときに全選択するか（F2/ダブルクリック=する、直接入力/IME=しない）。
    const editSelectAllRef = useRef(true)
    const composingRef = useRef(false)

    // --- IME プロキシ ---
    // グリッド本体（非編集状態）でフォーカスを保持する不可視 textarea。日本語等の IME で
    // セル上から直接入力を始めると composition がここで開始され、compositionend の確定
    // 文字列を初期値としてセルエディタを開く（Excel 同様の直接入力）。ネイティブ paste
    // イベントの受け皿にもなる（Firefox など readText 非対応環境でのペースト）。
    const proxyRef = useRef<HTMLTextAreaElement>(null)
    // 固定行バンドは本体とは別のスクロール領域なので、固定行のセルに重ねるプロキシは
    // バンド側にも必要（frozenRows=0 のときはバンドごと描画されない）。
    const bandProxyRef = useRef<HTMLTextAreaElement>(null)
    const [proxyComposing, setProxyComposing] = useState(false)
    const activeInBand = activeCell !== null && activeCell.row < bodyOffset
    const focusProxy = useCallback(() => {
        const target =
            activeInBand && bandProxyRef.current ? bandProxyRef.current : proxyRef.current
        target?.focus({ preventScroll: true })
    }, [activeInBand])
    // アクティブセルが固定行 ⇄ 本体をまたいだら、フォーカス中のプロキシを入れ替える。
    useEffect(() => {
        const el = document.activeElement
        if (el !== proxyRef.current && el !== bandProxyRef.current) return
        focusProxy()
    }, [focusProxy])

    // --- ヘッダ名編集 ---
    const [editingHeader, setEditingHeader] = useState<number | null>(null)
    const [headerEditValue, setHeaderEditValue] = useState("")
    const headerInputRef = useRef<HTMLInputElement>(null)

    // --- オートフィル ---
    const [fillDragging, setFillDragging] = useState(false)
    const [fillTarget, setFillTarget] = useState<Cell | null>(null)
    // ドラッグ中のエッジオートスクロール（window mousemove）から参照するミラー。
    const fillDraggingRef = useRef(false)
    useEffect(() => {
        fillDraggingRef.current = fillDragging
    }, [fillDragging])

    // --- リサイズ ---
    const [resizingCol, setResizingCol] = useState<number | null>(null)
    const resizeStartXRef = useRef(0)
    const resizeStartWRef = useRef(0)

    // --- 列ドラッグ並べ替え ---
    const [dragCol, setDragCol] = useState<number | null>(null)
    const [dropCol, setDropCol] = useState<number | null>(null)
    // 列見出しを押した位置。ここから一定以上動いたら並べ替えのドラッグとみなす。
    const [colPress, setColPress] = useState<{ col: number; x: number; id: number } | null>(null)

    // --- コンテキストメニュー ---
    const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)

    // --- 列見出しのコンテキストメニュー ---
    const [colMenu, setColMenu] = useState<{
        col: number
        cols: number[]
        x: number
        y: number
        anchor: DOMRect
    } | null>(null)

    // --- 並べ替え方式ピッカー（Column.sortModes 使用時） ---
    const [sortMenu, setSortMenu] = useState<{ col: number; x: number; y: number } | null>(null)

    // --- 編集可否 ---
    const columnEditable = useCallback(
        (c: number, r: number): boolean => {
            if (readOnly) return false
            const e = columns[c]?.editable
            if (e === undefined) return true
            return typeof e === "function" ? e({ row: r }) : e
        },
        [columns, readOnly],
    )

    // --- 検索ハイライト ---
    const searchHitSet = useMemo(() => {
        const s = new Set<string>()
        searchHighlights?.forEach((h) => s.add(`${h.row}:${h.col}`))
        return s
    }, [searchHighlights])

    // currentSearchHit が変わったらスクロール
    useEffect(() => {
        const el = bodyRef.current
        if (!currentSearchHit || !el) return
        const targetTop = Math.max(0, (currentSearchHit.row - bodyOffset) * rowHeight)
        const viewH = el.clientHeight
        const st = el.scrollTop
        if (targetTop < st || targetTop > st + viewH - rowHeight) {
            el.scrollTop = Math.max(0, targetTop - viewH / 3)
        }
    }, [currentSearchHit, rowHeight, bodyOffset])

    // --- 選択の通知 ---
    useEffect(() => {
        onSelectionChange?.(selections)
    }, [selections, onSelectionChange])

    // --- 選択統計 ---
    useEffect(() => {
        if (!onSelectionStats) return
        if (selRects.length === 0) {
            onSelectionStats(null)
            return
        }
        const count = totalCellCount(selRects)
        if (count > HEAVY_CELL_LIMIT) {
            onSelectionStats({ count, numericCount: 0, sum: null, average: null, partial: true })
            return
        }
        let numericCount = 0
        let sum = 0
        // 未取得（キャッシュ外）の行は値が分からないため集計から除外し、partial で明示する
        //（未取得を null 扱いで合算すると誤った合計/平均を無音で返してしまう）。
        let partial = false
        for (const rect of selRects) {
            for (let r = rect.r1; r <= rect.r2; r++) {
                if (!rows.has(r)) {
                    partial = true
                    continue
                }
                for (let c = rect.c1; c <= rect.c2; c++) {
                    const n = numericValue(getRawValue(r, c))
                    if (n !== null) {
                        sum += n
                        numericCount++
                    }
                }
            }
        }
        onSelectionStats({
            count,
            numericCount,
            sum: numericCount > 0 ? sum : null,
            average: numericCount > 0 ? sum / numericCount : null,
            partial: partial || undefined,
        })
    }, [selRects, rows, editBuffer.version, onSelectionStats, getRawValue])

    // --- スクロール（横方向はヘッダ/固定行へ同期） ---
    // scrollTop state は可視範囲（行 index）の算出にしか使わないため、行境界を跨いだときだけ
    // 更新する。ピクセル単位で毎スクロールイベント再レンダーすると、可視セル全体の再構築が
    // フレーム毎に走り列数が多いときに 60fps を割る。
    const handleScroll = useCallback(() => {
        const body = bodyRef.current
        if (!body) return
        lastScrollRef.current = { top: body.scrollTop, left: body.scrollLeft }
        if (headerRef.current) headerRef.current.scrollLeft = body.scrollLeft
        if (frozenRef.current) frozenRef.current.scrollLeft = body.scrollLeft
        syncFrozenOutlines(body.scrollLeft)
        const st = body.scrollTop
        setScrollTop((prev) =>
            Math.floor(st / rowHeight) === Math.floor(prev / rowHeight) ? prev : st,
        )
    }, [rowHeight, syncFrozenOutlines])

    // ヘッダ/固定バンド（overflow: hidden）の上でのホイールを本体スクロールへ転送する。
    // これが無いと固定行の上にポインタがあるときスクロールできないデッドゾーンになる。
    // deltaMode は環境で異なる（Firefox は行単位=1、まれにページ単位=2）。px 換算せずに
    // 加算すると行単位の環境では 1 ノッチ数 px しか動かず、実質スクロールできなくなる。
    const handleWheelForward = useCallback(
        (e: React.WheelEvent) => {
            const body = bodyRef.current
            // Ctrl+ホイールは拡大縮小なのでスクロールしない。
            if (!body || e.ctrlKey) return
            const vScale = e.deltaMode === 1 ? rowHeight : e.deltaMode === 2 ? body.clientHeight : 1
            const hScale = e.deltaMode === 1 ? rowHeight : e.deltaMode === 2 ? body.clientWidth : 1
            body.scrollTop += e.deltaY * vScale
            body.scrollLeft += e.deltaX * hScale
        },
        [rowHeight],
    )

    // --- Ctrl+ホイールでの拡大縮小 ---
    // ブラウザ自体の拡大縮小を止めるには passive でないリスナーが要るため、直接登録する。
    // タッチパッドのピンチは小さな量で何度も届くので、一定量たまるごとに 1 段動かす。
    useEffect(() => {
        const el = rootRef.current
        if (!el || !onZoomChange) return
        let accumulated = 0
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey) return
            e.preventDefault()
            accumulated += e.deltaMode === 0 ? e.deltaY : e.deltaY * ZOOM_WHEEL_DELTA
            if (Math.abs(accumulated) < ZOOM_WHEEL_DELTA) return
            const direction = accumulated < 0 ? 1 : -1
            accumulated = 0
            const next = clampZoom(Math.round((zoom + direction * ZOOM_STEP) * 10) / 10)
            if (next !== zoom) onZoomChange(next)
        }
        el.addEventListener("wheel", onWheel, { passive: false })
        return () => el.removeEventListener("wheel", onWheel)
    }, [zoom, onZoomChange])

    // --- 編集 ---
    const startEdit = useCallback(
        (r: number, c: number, initial?: string) => {
            if (!columnEditable(c, r)) return
            setCtxMenu(null)
            editingCellRef.current = { row: r, col: c }
            setEditingCell({ row: r, col: c })
            // 直接入力／IME で開いたとき（initial あり）は全選択しない。全選択すると次に打った
            // 文字が最初の 1 文字を置き換えてしまう（F2・ダブルクリックは従来どおり全選択）。
            editSelectAllRef.current = initial === undefined
            if (initial !== undefined) {
                setEditValue(initial)
            } else if (columns[c]?.type === "date") {
                // epoch ミリ秒でも input[type="date"] が初期値を表示できるよう正規化する。
                setEditValue(toDateInputValue(getRawValue(r, c)))
            } else {
                setEditValue(cellToInput(getRawValue(r, c)))
            }
        },
        [columnEditable, columns, getRawValue],
    )
    const cancelEdit = useCallback(() => {
        editingCellRef.current = null
        setEditingCell(null)
    }, [])
    /**
     * 編集を確定する。確定できたら true、列 validate に却下されたら false を返す。
     * 却下時はエディタを閉じずに入力内容を残し、その場で直せるようにする（Excel 同様）。
     * fillSelection のときは、選択中のすべてのセルに同じ入力を入れる（Ctrl+Enter）。
     */
    const commitEditValue = useCallback(
        (raw: string, fillSelection = false): boolean => {
            // ref で判定・クリアする（同一イベントサイクル内の blur による二重コミット防止）。
            const session = editingCellRef.current
            if (!session) return false
            const { row, col } = session
            const column = columns[col]
            if (!column) {
                editingCellRef.current = null
                setEditingCell(null)
                return false
            }
            const reject = (message: string): false => {
                platform.notify("error", message)
                // blur 経由で却下されたときはフォーカスをエディタへ戻す。
                editInputRef.current?.focus()
                return false
            }
            const targets: Cell[] = [{ row, col }]
            if (fillSelection && cellInRects(selRects, row, col)) {
                if (totalCellCount(selRects) > HEAVY_CELL_LIMIT) {
                    return reject(labels.selectionTooLarge)
                }
                const seen = new Set([`${row}:${col}`])
                for (const rect of selRects) {
                    for (let r = rect.r1; r <= Math.min(rect.r2, total - 1); r++) {
                        for (let c = rect.c1; c <= Math.min(rect.c2, columns.length - 1); c++) {
                            if (seen.has(`${r}:${c}`) || !columnEditable(c, r)) continue
                            seen.add(`${r}:${c}`)
                            targets.push({ row: r, col: c })
                        }
                    }
                }
            }
            const edits: CellEdit[] = []
            for (const target of targets) {
                const targetColumn = columns[target.col]!
                const oldValue = getRawValue(target.row, target.col)
                const newValue = parseInputValue(raw, targetColumn.type, targetColumn.options)
                const result = targetColumn.validate?.(newValue, { row: target.row })
                if (result === false) return reject("Invalid value")
                if (typeof result === "string") return reject(result)
                // 範囲へ入れるとき、未取得の行は元の値が分からないので必ず書く。
                const unknown = targets.length > 1 && !rows.has(target.row)
                if (newValue !== oldValue || unknown) {
                    edits.push({ ...target, oldValue, newValue })
                }
            }
            editingCellRef.current = null
            setEditingCell(null)
            applyEdits(edits)
            return true
        },
        [columns, columnEditable, getRawValue, applyEdits, platform, labels, rows, selRects, total],
    )
    const commitEdit = useCallback(
        (): boolean => commitEditValue(editValue),
        [commitEditValue, editValue],
    )

    useEffect(() => {
        const input = editInputRef.current
        if (!editingCell || !input) return
        input.focus()
        if (!(input instanceof HTMLSelectElement)) {
            if (editSelectAllRef.current) {
                input.select()
            } else if (input instanceof HTMLTextAreaElement || input.type === "text") {
                // 初期値つき（直接入力・IME）はキャレットを末尾に置く。type="date" 等は
                // setSelectionRange が使えないため何もしない。
                const end = input.value.length
                input.setSelectionRange(end, end)
            }
        } else if (typeof input.showPicker === "function") {
            // select 型はドロップダウンをその場で開く（未対応環境・権限が無い場合は無視）。
            try {
                input.showPicker()
            } catch {
                /* 対応していない環境ではフォーカスのみ */
            }
        }
    }, [editingCell])

    // --- セル操作 ---
    const handleCellMouseDown = useCallback(
        (r: number, c: number, e: React.MouseEvent) => {
            if (editingCell && editingCell.row === r && editingCell.col === c) return
            // validate に却下されたらセルから出さない（入力し直せるようエディタを残す）。
            // 既定動作を止めてフォーカスをエディタに残す。
            if (editingCell && !commitEdit()) {
                e.preventDefault()
                return
            }
            // 右クリックで選択を変えない（範囲を選んだままメニューを使えるように。範囲外なら
            // handleCellContextMenu が選び直す）。
            if (e.button !== 0) return
            setCtxMenu(null)
            if (e.shiftKey && activeCell) {
                updateActiveSelection({ start: activeCell, end: { row: r, col: c } })
            } else if (e.ctrlKey || e.metaKey) {
                setActiveCell({ row: r, col: c })
                addSelection({ start: { row: r, col: c }, end: { row: r, col: c } })
            } else {
                setActiveCell({ row: r, col: c })
                setSelection({ start: { row: r, col: c }, end: { row: r, col: c } })
            }
            isDraggingRef.current = true
        },
        [activeCell, editingCell, commitEdit, setSelection, updateActiveSelection, addSelection],
    )

    const handleCellMouseEnter = useCallback(
        (r: number, c: number) => {
            if (isDraggingRef.current && activeCell) {
                updateActiveSelection({ start: activeCell, end: { row: r, col: c } })
            }
            if (isRowDraggingRef.current && rowAnchorRef.current !== null) {
                updateActiveSelection({
                    start: { row: rowAnchorRef.current, col: 0 },
                    end: { row: r, col: columns.length - 1 },
                })
            }
            if (fillDragging) setFillTarget({ row: r, col: c })
        },
        [activeCell, fillDragging, columns.length, updateActiveSelection],
    )

    // --- オートフィル ---
    // ドラッグ先から方向（上下左右）を決める。ソース矩形からのはみ出しが最大の軸を採用する。
    type FillPlan = {
        direction: "down" | "up" | "left" | "right"
        rect: Rect // フィル対象（ソースを含まない）
    }
    const fillPlan = useMemo((): FillPlan | null => {
        if (!activeRange || fillTarget === null) return null
        const src = normalizeRect(activeRange)
        const below = fillTarget.row - src.r2
        const above = src.r1 - fillTarget.row
        const right = fillTarget.col - src.c2
        const left = src.c1 - fillTarget.col
        const max = Math.max(below, above, right, left)
        if (max <= 0) return null
        if (max === below) {
            return {
                direction: "down",
                rect: { r1: src.r2 + 1, r2: fillTarget.row, c1: src.c1, c2: src.c2 },
            }
        }
        if (max === above) {
            return {
                direction: "up",
                rect: { r1: fillTarget.row, r2: src.r1 - 1, c1: src.c1, c2: src.c2 },
            }
        }
        if (max === right) {
            return {
                direction: "right",
                rect: { r1: src.r1, r2: src.r2, c1: src.c2 + 1, c2: fillTarget.col },
            }
        }
        return {
            direction: "left",
            rect: { r1: src.r1, r2: src.r2, c1: fillTarget.col, c2: src.c1 - 1 },
        }
    }, [activeRange, fillTarget])

    const applyFill = useCallback(
        (copy: boolean) => {
            if (!activeRange || !fillPlan) return
            const src = normalizeRect(activeRange)
            const { direction } = fillPlan
            // 存在しない行までは埋めない（端でのオートスクロール中に行数を超えることがある）。
            const rect = { ...fillPlan.rect, r2: Math.min(fillPlan.rect.r2, total - 1) }
            if (rect.r2 < rect.r1 || rect.c2 < rect.c1) return
            // ペースト/クリアと同じ上限。端のオートスクロールで長時間ドラッグすると
            // 数十万セル分の編集が一度に生成されて固まるため抑止する。
            if ((rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1) > HEAVY_CELL_LIMIT) {
                platform.notify("error", labels.selectionTooLarge)
                return
            }
            const edits: CellEdit[] = []
            const push = (row: number, col: number, newValue: CellValue) => {
                if (!columnEditable(col, row)) return
                edits.push({ row, col, oldValue: getRawValue(row, col), newValue })
            }
            // 元の値を「埋める方向」の順に並べて続きを作る（上・左へは逆順）。
            const span = (from: number, to: number, reverse: boolean): number[] => {
                const list = Array.from({ length: to - from + 1 }, (_, i) => from + i)
                return reverse ? list.reverse() : list
            }
            if (direction === "down" || direction === "up") {
                const sourceRows = span(src.r1, src.r2, direction === "up")
                const targetRows = span(rect.r1, rect.r2, direction === "up")
                for (let c = rect.c1; c <= rect.c2; c++) {
                    const values = fillSeries(
                        sourceRows.map((r) => getRawValue(r, c)),
                        targetRows.length,
                        columns[c]?.type,
                        { copy },
                    )
                    targetRows.forEach((r, i) => push(r, c, values[i] ?? null))
                }
            } else {
                const sourceCols = span(src.c1, src.c2, direction === "left")
                const targetCols = span(rect.c1, rect.c2, direction === "left")
                // 横へ続きを作るのは、元も先もすべて同じ型の列のときだけ。
                const type = columns[src.c1]?.type
                const sameType = [...sourceCols, ...targetCols].every(
                    (c) => columns[c]?.type === type,
                )
                for (let r = rect.r1; r <= rect.r2; r++) {
                    const values = fillSeries(
                        sourceCols.map((c) => getRawValue(r, c)),
                        targetCols.length,
                        type,
                        { copy: copy || !sameType },
                    )
                    targetCols.forEach((c, i) => push(r, c, values[i] ?? null))
                }
            }
            applyEdits(edits)
            // 選択をソース＋フィル範囲へ広げる。
            setSelection({
                start: { row: Math.min(src.r1, rect.r1), col: Math.min(src.c1, rect.c1) },
                end: { row: Math.max(src.r2, rect.r2), col: Math.max(src.c2, rect.c2) },
            })
            onAutoFill?.({
                sourceRange: {
                    start: { row: src.r1, col: src.c1 },
                    end: { row: src.r2, col: src.c2 },
                },
                direction,
                toEnd: false,
                ...(copy ? { copy } : {}),
            })
        },
        [
            activeRange,
            fillPlan,
            total,
            columns,
            columnEditable,
            getRawValue,
            applyEdits,
            setSelection,
            onAutoFill,
            platform,
            labels,
        ],
    )

    // フィルハンドルのダブルクリック → 末尾までのフィル要求（D9）。extent と値はサーバ/
    // ドメイン依存のためグリッドは埋めず、onAutoFill(toEnd: true) でホストに委ねる。
    const handleFillHandleDoubleClick = useCallback(
        (e: React.MouseEvent) => {
            e.preventDefault()
            e.stopPropagation()
            if (!activeRange || !onAutoFill) return
            const src = normalizeRect(activeRange)
            onAutoFill({
                sourceRange: {
                    start: { row: src.r1, col: src.c1 },
                    end: { row: src.r2, col: src.c2 },
                },
                direction: "down",
                toEnd: true,
                ...(e.ctrlKey || e.metaKey ? { copy: true } : {}),
            })
        },
        [activeRange, onAutoFill],
    )

    useEffect(() => {
        const up = (e: MouseEvent) => {
            isDraggingRef.current = false
            isRowDraggingRef.current = false
            isColDraggingRef.current = false
            if (fillDragging && fillTarget !== null) {
                // Excel と同じく、離した時点で Ctrl（Mac は Cmd）が押されていればくり返す。
                applyFill(e.ctrlKey || e.metaKey)
            }
            setFillDragging(false)
            setFillTarget(null)
        }
        window.addEventListener("mouseup", up)
        return () => window.removeEventListener("mouseup", up)
    }, [fillDragging, fillTarget, applyFill])

    const handleFillHandleMouseDown = useCallback((e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        setFillDragging(true)
    }, [])

    // コンテンツ座標 x（行ヘッダ込み）から列 index を求める。
    const colAtX = useCallback(
        (x: number): number => {
            let left = rowHeaderWidth
            for (let i = 0; i < columns.length; i++) {
                left += getColWidth(i)
                if (x < left) return i
            }
            return columns.length - 1
        },
        [columns.length, getColWidth, rowHeaderWidth],
    )

    // --- ドラッグ中のエッジオートスクロール（C: 選択/行選択/フィル） ---
    // ビューポート端へ近づいたら本体をスクロールし、ポインタ座標から対象セルを算出して
    // 選択/フィルターゲットを更新する（mouseenter はスクロールで新しく現れたセルには
    // 発火しないため、座標からの算出が必要）。
    useEffect(() => {
        const onMove = (e: MouseEvent) => {
            const dragging =
                isDraggingRef.current || isRowDraggingRef.current || fillDraggingRef.current
            if (!dragging) return
            const el = bodyRef.current
            if (!el) return
            const rect = el.getBoundingClientRect()
            let dy = 0
            let dx = 0
            if (e.clientY < rect.top + EDGE_SCROLL_ZONE) {
                dy = Math.max(
                    -EDGE_SCROLL_MAX_SPEED,
                    (e.clientY - (rect.top + EDGE_SCROLL_ZONE)) / 2,
                )
            } else if (e.clientY > rect.bottom - EDGE_SCROLL_ZONE) {
                dy = Math.min(
                    EDGE_SCROLL_MAX_SPEED,
                    (e.clientY - (rect.bottom - EDGE_SCROLL_ZONE)) / 2,
                )
            }
            if (e.clientX < rect.left + EDGE_SCROLL_ZONE) {
                dx = Math.max(
                    -EDGE_SCROLL_MAX_SPEED,
                    (e.clientX - (rect.left + EDGE_SCROLL_ZONE)) / 2,
                )
            } else if (e.clientX > rect.right - EDGE_SCROLL_ZONE) {
                dx = Math.min(
                    EDGE_SCROLL_MAX_SPEED,
                    (e.clientX - (rect.right - EDGE_SCROLL_ZONE)) / 2,
                )
            }
            if (dy === 0 && dx === 0) return
            el.scrollTop += dy
            el.scrollLeft += dx
            // ポインタ位置のセルを算出（本体座標。フローズンバンド上は本体先頭にクランプ）。
            const y = Math.max(0, e.clientY - rect.top) + el.scrollTop
            const row = Math.max(
                bodyOffset,
                Math.min(total - 1, bodyOffset + Math.floor(y / rowHeight)),
            )
            const x = Math.max(0, e.clientX - rect.left) + el.scrollLeft
            const col = Math.max(0, Math.min(columns.length - 1, colAtX(x)))
            if (isDraggingRef.current && activeCell) {
                updateActiveSelection({ start: activeCell, end: { row, col } })
            } else if (isRowDraggingRef.current && rowAnchorRef.current !== null) {
                updateActiveSelection({
                    start: { row: rowAnchorRef.current, col: 0 },
                    end: { row, col: columns.length - 1 },
                })
            } else if (fillDraggingRef.current) {
                setFillTarget({ row, col })
            }
        }
        window.addEventListener("mousemove", onMove)
        return () => window.removeEventListener("mousemove", onMove)
    }, [activeCell, bodyOffset, colAtX, columns.length, rowHeight, total, updateActiveSelection])

    // --- 行ヘッダ（行全体の選択） ---
    const fullRow = useCallback(
        (a: number, b: number): Selection => ({
            start: { row: a, col: 0 },
            end: { row: b, col: columns.length - 1 },
        }),
        [columns.length],
    )
    const handleRowHeaderMouseDown = useCallback(
        (r: number, e: React.MouseEvent) => {
            if (editingCell && !commitEdit()) {
                e.preventDefault()
                return
            }
            if (e.button !== 0) return
            setCtxMenu(null)
            if (e.shiftKey && rowAnchorRef.current !== null) {
                updateActiveSelection(fullRow(rowAnchorRef.current, r))
            } else if (e.ctrlKey || e.metaKey) {
                rowAnchorRef.current = r
                setActiveCell({ row: r, col: 0 })
                addSelection(fullRow(r, r))
            } else {
                rowAnchorRef.current = r
                setActiveCell({ row: r, col: 0 })
                setSelection(fullRow(r, r))
            }
            isRowDraggingRef.current = true
        },
        [editingCell, commitEdit, fullRow, setSelection, updateActiveSelection, addSelection],
    )

    // --- 列ヘッダ（列全体の選択） ---
    const fullCol = useCallback(
        (a: number, b: number): Selection => ({
            start: { row: 0, col: a },
            end: { row: total - 1, col: b },
        }),
        [total],
    )
    const handleColHeaderMouseDown = useCallback(
        (c: number, e: React.MouseEvent) => {
            if (editingHeader !== null) return
            if (editingCell && !commitEdit()) {
                e.preventDefault()
                return
            }
            if (e.button !== 0) return
            setCtxMenu(null)
            if (e.shiftKey && colAnchorRef.current !== null) {
                updateActiveSelection(fullCol(colAnchorRef.current, c))
            } else if (e.ctrlKey || e.metaKey) {
                colAnchorRef.current = c
                setActiveCell({ row: 0, col: c })
                addSelection(fullCol(c, c))
            } else {
                colAnchorRef.current = c
                setActiveCell({ row: 0, col: c })
                setSelection(fullCol(c, c))
            }
            // 列名をつかんだときは並べ替えのドラッグになるので、範囲選択は始めない。
            const onLabel = (e.target as HTMLElement).closest(".vox-header-label") !== null
            isColDraggingRef.current = !(onColumnReorder && onLabel)
        },
        [
            editingHeader,
            editingCell,
            onColumnReorder,
            commitEdit,
            fullCol,
            setSelection,
            updateActiveSelection,
            addSelection,
        ],
    )
    const handleColHeaderMouseEnter = useCallback(
        (c: number) => {
            if (isColDraggingRef.current && colAnchorRef.current !== null) {
                updateActiveSelection(fullCol(colAnchorRef.current, c))
            }
        },
        [fullCol, updateActiveSelection],
    )

    const handleSelectAll = useCallback(() => {
        if (editingCell && !commitEdit()) return
        setActiveCell({ row: 0, col: 0 })
        setSelection({
            start: { row: 0, col: 0 },
            end: { row: total - 1, col: columns.length - 1 },
        })
    }, [editingCell, commitEdit, total, columns.length, setSelection])

    // --- ヘッダ名編集 ---
    const startHeaderEdit = useCallback(
        (c: number) => {
            if (!onColumnRename) return
            editingCellRef.current = null
            setEditingCell(null)
            setSelection(null)
            setActiveCell(null)
            setEditingHeader(c)
            setHeaderEditValue(columns[c]?.name ?? "")
        },
        [onColumnRename, columns, setSelection],
    )
    const commitHeaderEdit = useCallback(() => {
        if (editingHeader === null) return
        const name = headerEditValue.trim()
        if (name && name !== columns[editingHeader]?.name) onColumnRename?.(editingHeader, name)
        setEditingHeader(null)
    }, [editingHeader, headerEditValue, columns, onColumnRename])
    useEffect(() => {
        if (editingHeader !== null && headerInputRef.current) {
            headerInputRef.current.focus()
            headerInputRef.current.select()
        }
    }, [editingHeader])

    // 列 c の「有効な並べ替え方式 id」: 現在のソート指定 > defaultSortMode > 先頭。
    // sortModes 未指定なら undefined（＝方式なしの従来動作）。
    const activeSortMode = useCallback(
        (c: number): string | undefined => {
            const col = columns[c]
            if (!col?.sortModes?.length) return undefined
            const current = sort.find((s) => s.column === col.name)
            return current?.mode ?? col.defaultSortMode ?? col.sortModes[0]?.id
        },
        [columns, sort],
    )

    // --- ソート（none→asc→desc→なし のトグル。方式ありなら mode を載せる） ---
    // 通常クリックは「この列だけのソートに置換」、Shift+クリックで多列ソートに追加する
    //（Excel/主要グリッドの定石。常に追加だと 2 列目以降が意図せず第 2 キーになる）。
    const handleSortClick = useCallback(
        (c: number, additive: boolean) => {
            const name = columns[c]?.name
            if (!name || !onSortChange) return
            const mode = activeSortMode(c)
            const current = sort.find((s) => s.column === name)
            const others = additive ? sort.filter((s) => s.column !== name) : []
            let next: SortSpec[]
            if (!current) {
                const spec: SortSpec = mode
                    ? { column: name, direction: "asc", mode }
                    : { column: name, direction: "asc" }
                next = [...others, spec]
            } else if (current.direction === "asc") {
                const spec: SortSpec = { ...current, direction: "desc" }
                next = additive ? sort.map((s) => (s.column === name ? spec : s)) : [spec]
            } else {
                next = additive ? others : []
            }
            onSortChange(next)
        },
        [columns, onSortChange, sort, activeSortMode],
    )

    // 方式ピッカーで方式を選ぶ: 現在の direction を保ち（未ソートなら asc）、mode を差し替えて即ソート。
    const applySortMode = useCallback(
        (c: number, mode: string) => {
            const name = columns[c]?.name
            if (!name || !onSortChange) {
                setSortMenu(null)
                return
            }
            const current = sort.find((s) => s.column === name)
            const spec: SortSpec = { column: name, direction: current?.direction ?? "asc", mode }
            onSortChange(
                current ? sort.map((s) => (s.column === name ? spec : s)) : [...sort, spec],
            )
            setSortMenu(null)
        },
        [columns, onSortChange, sort],
    )

    const clearSortColumn = useCallback(
        (c: number) => {
            const name = columns[c]?.name
            if (name && onSortChange) onSortChange(sort.filter((s) => s.column !== name))
            setSortMenu(null)
        },
        [columns, onSortChange, sort],
    )

    const handleFilterClick = useCallback(
        (c: number, e: React.MouseEvent) => {
            e.stopPropagation()
            if (!onFilterButtonClick) return
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
            onFilterButtonClick(c, rect)
        },
        [onFilterButtonClick],
    )

    // --- 列ドラッグ並べ替え（列順の反映はホスト＝controlled） ---
    // HTML5 のドラッグ＆ドロップは使わない。ファイルのドロップを受け取るデスクトップアプリ
    //（Windows の Tauri の既定設定）では、画面内の HTML5 ドラッグが届かないため。
    const handleColPointerDown = useCallback(
        (c: number, e: React.PointerEvent) => {
            if (!onColumnReorder || e.button !== 0 || e.pointerType === "touch") return
            setColPress({ col: c, x: e.clientX, id: e.pointerId })
        },
        [onColumnReorder],
    )
    /** 画面上の x から列 index を求める（固定列はスクロールしない）。 */
    const headerColAt = useCallback(
        (clientX: number): number => {
            const left = headerRef.current?.getBoundingClientRect().left ?? 0
            const x = Math.max(0, clientX - left) + rowHeaderWidth
            const frozenRight = colLeft(Math.max(0, Math.min(frozenColumns, columns.length)))
            return colAtX(x < frozenRight ? x : x + (bodyRef.current?.scrollLeft ?? 0))
        },
        [colAtX, colLeft, columns.length, frozenColumns, rowHeaderWidth],
    )
    const dragMovedRef = useRef(false)
    useEffect(() => {
        if (!colPress) return
        const finish = () => {
            dragMovedRef.current = false
            setColPress(null)
            setDragCol(null)
            setDropCol(null)
        }
        const onMove = (e: PointerEvent) => {
            if (e.pointerId !== colPress.id) return
            if (!dragMovedRef.current) {
                if (Math.abs(e.clientX - colPress.x) < COLUMN_DRAG_THRESHOLD) return
                dragMovedRef.current = true
                setDragCol(colPress.col)
            }
            // 見出しの左右の端まで来たら横へスクロールする（ヘッダは handleScroll で追従）。
            const body = bodyRef.current
            const rect = headerRef.current?.getBoundingClientRect()
            if (body && rect) {
                if (e.clientX > rect.right - EDGE_SCROLL_ZONE) {
                    body.scrollLeft += EDGE_SCROLL_MAX_SPEED
                } else if (e.clientX < rect.left + EDGE_SCROLL_ZONE) {
                    body.scrollLeft -= EDGE_SCROLL_MAX_SPEED
                }
            }
            setDropCol(headerColAt(e.clientX))
        }
        const onUp = (e: PointerEvent) => {
            if (e.pointerId !== colPress.id) return
            const to = dragMovedRef.current ? headerColAt(e.clientX) : colPress.col
            finish()
            if (to !== colPress.col) onColumnReorder?.(colPress.col, to)
        }
        const onCancel = (e: PointerEvent) => {
            if (e.pointerId === colPress.id) finish()
        }
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") finish()
        }
        window.addEventListener("pointermove", onMove)
        window.addEventListener("pointerup", onUp)
        window.addEventListener("pointercancel", onCancel)
        window.addEventListener("keydown", onKey)
        return () => {
            window.removeEventListener("pointermove", onMove)
            window.removeEventListener("pointerup", onUp)
            window.removeEventListener("pointercancel", onCancel)
            window.removeEventListener("keydown", onKey)
        }
    }, [colPress, headerColAt, onColumnReorder])

    // --- リサイズ ---
    const handleResizeStart = useCallback(
        (c: number, e: React.MouseEvent) => {
            e.preventDefault()
            e.stopPropagation()
            setResizingCol(c)
            resizeStartXRef.current = e.clientX
            resizeStartWRef.current = getColWidth(c)
        },
        [getColWidth],
    )
    useEffect(() => {
        if (resizingCol === null) return
        const move = (e: MouseEvent) => {
            applyColWidth(
                resizingCol,
                resizeStartWRef.current + (e.clientX - resizeStartXRef.current),
            )
        }
        const up = () => setResizingCol(null)
        window.addEventListener("mousemove", move)
        window.addEventListener("mouseup", up)
        return () => {
            window.removeEventListener("mousemove", move)
            window.removeEventListener("mouseup", up)
        }
    }, [resizingCol, applyColWidth])

    const measureCanvasRef = useRef<HTMLCanvasElement | null>(null)
    const autoFitColumn = useCallback(
        (c: number) => {
            if (!measureCanvasRef.current)
                measureCanvasRef.current = document.createElement("canvas")
            const ctx = measureCanvasRef.current.getContext("2d")
            if (!ctx) return
            const sample = bodyRef.current?.querySelector(".vox-cell")
            if (sample) {
                const cs = getComputedStyle(sample)
                ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
            } else {
                ctx.font = `${fontSize}px sans-serif`
            }
            let max = ctx.measureText(columns[c]?.name ?? "").width + 48
            rows.forEach((_, r) => {
                const text = getCellText(r, c)
                // 改行を含む値は、いちばん長い行に合わせる。
                for (const line of text.split("\n")) {
                    if (line) max = Math.max(max, ctx.measureText(line).width)
                }
            })
            applyColWidth(c, Math.min(MAX_AUTOFIT_WIDTH * zoom, max + 16))
        },
        [columns, rows, getCellText, applyColWidth, fontSize, zoom],
    )

    // --- クリップボード ---
    /**
     * 選択範囲の値リゾルバを返す。キャッシュ外の行はバルク取得してから解決するため、
     * スクロールしていない範囲を含むコピーでも空文字にならない。ローカル編集を優先する。
     * 上限超過は confirm（それでも巨大なら打ち切り）。キャンセル/失敗時は null。
     */
    const resolveSelectionValues = useCallback(
        async (rects: Rect[]): Promise<((r: number, c: number) => CellValue) | null> => {
            const count = totalCellCount(rects)
            if (count > HARD_CELL_LIMIT) {
                platform.notify("error", labels.selectionTooLarge)
                return null
            }
            if (count > LARGE_COPY_CONFIRM_LIMIT) {
                const ok = await platform.confirm({
                    title: labels.confirmLargeCopyTitle,
                    message: labels.confirmLargeCopyMessage,
                    confirmLabel: labels.confirmOk,
                    cancelLabel: labels.confirmCancel,
                })
                // ダイアログにフォーカスが移っているので、結果に関わらずグリッドへ戻す。
                focusProxy()
                if (!ok) return null
            }
            // 未取得の行範囲を洗い出す。
            const missing: [number, number][] = []
            for (const rect of rects) {
                let runStart = -1
                for (let r = rect.r1; r <= Math.min(rect.r2, total - 1); r++) {
                    if (!rows.has(r)) {
                        if (runStart < 0) runStart = r
                    } else if (runStart >= 0) {
                        missing.push([runStart, r])
                        runStart = -1
                    }
                }
                if (runStart >= 0) missing.push([runStart, Math.min(rect.r2, total - 1) + 1])
            }
            let fetched: Map<number, VisibleRow> | null = null
            if (missing.length > 0) {
                const toastId = platform.notify("loading", labels.preparingCopy)
                try {
                    fetched = new Map()
                    for (const [s, e] of missing) {
                        const part = await fetchRange(s, e)
                        for (const [k, v] of part) fetched.set(k, v)
                    }
                } catch (err) {
                    onError?.(err, { phase: "clipboard" })
                    return null
                } finally {
                    platform.notify("success", "", { id: toastId, durationMs: 1 })
                }
            }
            return (r: number, c: number): CellValue => {
                const edited = editBuffer.getEditedValue(r, c)
                if (edited !== undefined) return edited
                const row = rows.get(r) ?? fetched?.get(r)
                return row?.values[c] ?? null
            }
        },
        [platform, labels, rows, total, fetchRange, editBuffer, onError, focusProxy],
    )

    /**
     * 取得済みのセルだけで TSV を組み立てる（同期）。未取得行を含む・上限を超える場合は
     * null を返し、呼び出し側が非同期のバルク取得経路にフォールバックする。
     * Safari 等はユーザー操作と同じタスク内でのクリップボード書き込みしか許可しないため、
     * 通常のコピーはこの同期経路で書き込む。
     */
    const buildTsvFromCache = useCallback(
        (rects: Rect[]): string | null => {
            if (rects.length === 0) return null
            if (totalCellCount(rects) > LARGE_COPY_CONFIRM_LIMIT) return null
            for (const rect of rects) {
                for (let r = rect.r1; r <= Math.min(rect.r2, total - 1); r++) {
                    if (!rows.has(r)) return null
                }
            }
            // コピーは raw 値（整形前）で書き出す。整形済み文字列（例: "$99,000"）を書き出すと
            // 同一グリッドへの再ペーストで数値が文字列化する。
            return buildTsv(rects, (r, c) => cellToClipboardText(getRawValue(r, c)))
        },
        [rows, total, getRawValue],
    )

    /** コピーできたら true。失敗・キャンセル時は false（カットはこの結果を見てから消す）。 */
    const handleCopy = useCallback(async (): Promise<boolean> => {
        if (selRects.length === 0) return false
        try {
            const getValue = await resolveSelectionValues(selRects)
            if (!getValue) return false
            await platform.writeText(
                buildTsv(selRects, (r, c) => cellToClipboardText(getValue(r, c))),
            )
            return true
        } catch (err) {
            onError?.(err, { phase: "clipboard" })
            return false
        }
    }, [selRects, resolveSelectionValues, platform, onError])

    /** 選択範囲を CSV としてエクスポートする（platform.saveFile）。 */
    const handleExportCsv = useCallback(async () => {
        if (selRects.length === 0) return
        try {
            const getValue = await resolveSelectionValues(selRects)
            if (!getValue) return
            const csv = buildCsv(selRects, (r, c) => cellToClipboardText(getValue(r, c)))
            await platform.saveFile({
                suggestedName: "selection.csv",
                mimeType: "text/csv",
                data: csv,
            })
        } catch (err) {
            onError?.(err, { phase: "clipboard" })
        }
    }, [selRects, resolveSelectionValues, platform, onError])

    /** 選択範囲の内容を空にする（Delete キー/カット共通。型に応じた空値: string="", 他=null）。 */
    const clearSelectedCells = useCallback(() => {
        if (readOnly || selRects.length === 0) return
        if (totalCellCount(selRects) > HEAVY_CELL_LIMIT) {
            platform.notify("error", labels.selectionTooLarge)
            return
        }
        const edits: CellEdit[] = []
        const seen = new Set<string>()
        for (const rect of selRects) {
            for (let r = rect.r1; r <= Math.min(rect.r2, total - 1); r++) {
                for (let c = rect.c1; c <= rect.c2; c++) {
                    const key = `${r}:${c}`
                    if (seen.has(key) || !columnEditable(c, r)) continue
                    seen.add(key)
                    const col = columns[c]
                    edits.push({
                        row: r,
                        col: c,
                        oldValue: getRawValue(r, c),
                        newValue: parseInputValue("", col?.type, col?.options),
                    })
                }
            }
        }
        applyEdits(edits)
    }, [
        readOnly,
        selRects,
        total,
        columns,
        columnEditable,
        getRawValue,
        applyEdits,
        platform,
        labels,
    ])

    const handleCut = useCallback(async () => {
        if (readOnly) return
        if (selRects.length === 0) return
        if (totalCellCount(selRects) > HEAVY_CELL_LIMIT) {
            platform.notify("error", labels.selectionTooLarge)
            return
        }
        // コピーに失敗（権限拒否・キャンセル等）したら消さない。消したうえにクリップボードにも
        // 残っていない、というデータ消失を防ぐ。
        const copied = await handleCopy()
        if (!copied) return
        clearSelectedCells()
    }, [readOnly, selRects, platform, labels, handleCopy, clearSelectedCells])

    /**
     * TSV テキストを貼り付ける。アンカーはアクティブレンジの左上（Excel 同様）。
     * 選択矩形が貼り付けデータの整数倍のときはタイル状に繰り返す（paste-expand）。
     * 最終行を超える分は onAppendRow でホストに行追加を依頼し、行が増えてから貼る
     *（グリッドはデータを所有しないため、行を作るのはホストの役目）。
     */
    const applyPasteText = useCallback(
        async (text: string) => {
            if (readOnly) return
            const grid = parseTsv(text)
            const gh = grid.length
            const gw = grid.reduce((m, line) => Math.max(m, line.length), 0)
            if (gh === 0 || gw === 0) return
            const anchor = selMin ? { row: selMin.r1, col: selMin.c1 } : activeCell
            if (!anchor) return
            // 貼り付け回数（タイル）: 選択がデータの整数倍のときのみ繰り返す。
            let tilesR = 1
            let tilesC = 1
            if (selMin) {
                const selH = selMin.r2 - selMin.r1 + 1
                const selW = selMin.c2 - selMin.c1 + 1
                if (selH % gh === 0) tilesR = selH / gh
                if (selW % gw === 0) tilesC = selW / gw
            }
            const totalCells = gh * gw * tilesR * tilesC
            if (totalCells > HEAVY_CELL_LIMIT) {
                platform.notify("error", labels.selectionTooLarge)
                return
            }
            // 貼り付けに必要な行数が足りなければ、ホストへ追加を依頼して反映を待つ。
            const neededRows = anchor.row + gh * tilesR
            let available = total
            if (neededRows > available && onAppendRow) {
                await onAppendRow(available, neededRows - available)
                available = await waitForTotal(neededRows)
            }
            const edits: CellEdit[] = []
            let maxR = anchor.row
            let maxC = anchor.col
            // 表の外へはみ出して貼れなかったセル数（無言で捨てず、あとで通知する）。
            let clipped = 0
            for (let tr = 0; tr < tilesR; tr++) {
                for (let tc = 0; tc < tilesC; tc++) {
                    for (let ri = 0; ri < gh; ri++) {
                        const line = grid[ri]!
                        for (let ci = 0; ci < line.length; ci++) {
                            const row = anchor.row + tr * gh + ri
                            const col = anchor.col + tc * gw + ci
                            if (row >= available || col >= columns.length) {
                                clipped++
                                continue
                            }
                            if (!columnEditable(col, row)) continue
                            const column = columns[col]
                            maxR = Math.max(maxR, row)
                            maxC = Math.max(maxC, col)
                            edits.push({
                                row,
                                col,
                                oldValue: getRawValue(row, col),
                                newValue: parseInputValue(
                                    line[ci] ?? "",
                                    column?.type,
                                    column?.options,
                                ),
                            })
                        }
                    }
                }
            }
            applyEdits(edits)
            if (clipped > 0) platform.notify("info", labels.pasteClipped)
            // 貼り付け範囲を選択する（Excel 同様）。
            if (edits.length > 0) {
                setSelection({
                    start: { row: anchor.row, col: anchor.col },
                    end: { row: maxR, col: maxC },
                })
                setActiveCell({ row: anchor.row, col: anchor.col })
            }
        },
        [
            readOnly,
            selMin,
            activeCell,
            total,
            columns,
            columnEditable,
            getRawValue,
            applyEdits,
            setSelection,
            platform,
            labels,
            onAppendRow,
            waitForTotal,
        ],
    )

    /** コンテキストメニューからのペースト（キーボードはネイティブ paste イベント経由）。 */
    const handlePasteFromMenu = useCallback(async () => {
        if (readOnly) return
        try {
            const text = await platform.readText()
            if (text) await applyPasteText(text)
        } catch (err) {
            onError?.(err, { phase: "clipboard" })
        }
    }, [readOnly, platform, applyPasteText, onError])

    // --- 上・左のセルの値で埋める（Ctrl+D / Ctrl+R） ---
    /**
     * 選択範囲の先頭の行（列）の値で、残りを埋める。1 行（列）だけの選択なら 1 つ上（左）の
     * 値を入れる。元になる行が未取得なら取りに行く（空の値で上書きしないため）。
     */
    const fillFromEdge = useCallback(
        async (direction: "down" | "right") => {
            if (readOnly || selRects.length === 0) return
            if (totalCellCount(selRects) > HEAVY_CELL_LIMIT) {
                platform.notify("error", labels.selectionTooLarge)
                return
            }
            const down = direction === "down"
            const jobs: { target: Rect; source: Rect }[] = []
            for (const selRect of selRects) {
                const rect = {
                    ...selRect,
                    r2: Math.min(selRect.r2, total - 1),
                    c2: Math.min(selRect.c2, columns.length - 1),
                }
                const single = down ? rect.r1 === rect.r2 : rect.c1 === rect.c2
                const from = (down ? rect.r1 : rect.c1) - (single ? 1 : 0)
                if (from < 0 || rect.r1 > rect.r2 || rect.c1 > rect.c2) continue
                jobs.push(
                    down
                        ? {
                              source: { ...rect, r1: from, r2: from },
                              target: { ...rect, r1: from + 1 },
                          }
                        : {
                              source: { ...rect, c1: from, c2: from },
                              target: { ...rect, c1: from + 1 },
                          },
                )
            }
            const fetched = new Map<number, VisibleRow>()
            const isMissing = (r: number) => !rows.has(r) && !fetched.has(r)
            const keyBefore = prevEditKeyRef.current
            try {
                for (const { source } of jobs) {
                    let missing = false
                    for (let r = source.r1; r <= source.r2 && !missing; r++) missing = isMissing(r)
                    if (!missing) continue
                    for (const [r, row] of await fetchRange(source.r1, source.r2 + 1)) {
                        fetched.set(r, row)
                    }
                    // 待つ間に並べ替えなどで行が入れ替わった・取得が中断されたときは何もしない。
                    if (prevEditKeyRef.current !== keyBefore) return
                    for (let r = source.r1; r <= source.r2; r++) if (isMissing(r)) return
                }
            } catch (err) {
                onError?.(err, { phase: "fetch" })
                return
            }
            const edits: CellEdit[] = []
            const seen = new Set<string>()
            for (const { source, target } of jobs) {
                for (let r = target.r1; r <= target.r2; r++) {
                    for (let c = target.c1; c <= target.c2; c++) {
                        if (seen.has(`${r}:${c}`) || !columnEditable(c, r)) continue
                        seen.add(`${r}:${c}`)
                        const sr = down ? source.r1 : r
                        const sc = down ? c : source.c1
                        const edited = editBuffer.getEditedValue(sr, sc)
                        const loaded = rows.get(sr) ?? fetched.get(sr)
                        edits.push({
                            row: r,
                            col: c,
                            oldValue: getRawValue(r, c),
                            newValue: edited !== undefined ? edited : (loaded?.values[sc] ?? null),
                        })
                    }
                }
            }
            applyEdits(edits)
        },
        [
            readOnly,
            selRects,
            platform,
            labels,
            total,
            columns.length,
            rows,
            fetchRange,
            onError,
            columnEditable,
            editBuffer,
            getRawValue,
            applyEdits,
        ],
    )

    // --- キーボード ---
    /** 画面外なら見える位置までスクロールする。null の方向は動かさない。 */
    const scrollIntoView = useCallback(
        (row: number | null, col: number | null) => {
            const el = bodyRef.current
            if (!el) return
            if (row !== null) {
                const top = (row - bodyOffset) * rowHeight
                if (top < el.scrollTop) el.scrollTop = top
                else if (top + rowHeight > el.scrollTop + el.clientHeight)
                    el.scrollTop = top + rowHeight - el.clientHeight
            }
            if (col !== null) {
                // 横方向: 固定列の右端〜ビューポート右端に収まるようスクロールする。
                const frozenN = Math.max(0, Math.min(frozenColumns, columns.length))
                if (col >= frozenN) {
                    let frozenW = 0
                    for (let i = 0; i < frozenN; i++) frozenW += getColWidth(i)
                    const cellLeft = colLeft(col)
                    const cellRight = cellLeft + getColWidth(col)
                    const viewLeft = el.scrollLeft + rowHeaderWidth + frozenW
                    const viewRight = el.scrollLeft + el.clientWidth
                    if (cellLeft < viewLeft) {
                        el.scrollLeft = Math.max(0, cellLeft - rowHeaderWidth - frozenW)
                    } else if (cellRight > viewRight) {
                        el.scrollLeft = cellRight - el.clientWidth
                    }
                }
            }
        },
        [
            columns.length,
            bodyOffset,
            rowHeight,
            frozenColumns,
            getColWidth,
            colLeft,
            rowHeaderWidth,
        ],
    )
    const moveActive = useCallback(
        (nr: number, nc: number) => {
            const row = Math.max(0, Math.min(total - 1, nr))
            const col = Math.max(0, Math.min(columns.length - 1, nc))
            setActiveCell({ row, col })
            setSelection({ start: { row, col }, end: { row, col } })
            scrollIntoView(row, col)
        },
        [total, columns.length, setSelection, scrollIntoView],
    )
    /**
     * 矢印キー。jump（Ctrl）ならデータの端まで、そうでなければ 1 つ動く。
     * extend（Shift）なら、いまのセルは動かさずに選択範囲の終点だけを動かす（Excel 同様）。
     */
    const moveByArrow = useCallback(
        (cell: Cell, dr: number, dc: number, extend: boolean, jump: boolean) => {
            const head = extend && activeRange ? activeRange.end : cell
            const step = dr + dc > 0 ? 1 : -1
            const hasValue = (r: number, c: number): boolean | undefined => {
                const edited = editBuffer.getEditedValue(r, c)
                if (edited === undefined && !rows.has(r)) return undefined
                const value = getRawValue(r, c)
                return value !== null && value !== ""
            }
            let row = head.row + dr
            let col = head.col + dc
            if (jump && dr !== 0) {
                row = findDataEdge(head.row, total, step, (r) => hasValue(r, cell.col))
            } else if (jump) {
                col = findDataEdge(head.col, columns.length, step, (c) => hasValue(cell.row, c))
            }
            if (!extend) {
                moveActive(row, col)
                return
            }
            row = Math.max(0, Math.min(total - 1, row))
            col = Math.max(0, Math.min(columns.length - 1, col))
            updateActiveSelection({ start: activeRange?.start ?? cell, end: { row, col } })
            // 動かした方向だけ追従する（列全体を選んで横へ広げたとき、最終行へ飛ばないように）。
            scrollIntoView(dr !== 0 ? row : null, dc !== 0 ? col : null)
        },
        [
            activeRange,
            editBuffer,
            rows,
            getRawValue,
            total,
            columns.length,
            moveActive,
            updateActiveSelection,
            scrollIntoView,
        ],
    )
    /**
     * Enter / Tab での移動。複数セルを選んでいれば、選択を保ったまま範囲の中を回る。
     * 範囲の中を回ったら true。
     */
    const stepInSelection = useCallback(
        (cell: Cell, order: "column" | "row", back: boolean): boolean => {
            if (!selMin || totalCellCount([selMin]) <= 1) return false
            if (!cellInRects([selMin], cell.row, cell.col)) return false
            const next = nextCellInRect(selMin, cell, order, back ? -1 : 1)
            setActiveCell(next)
            scrollIntoView(next.row, next.col)
            return true
        },
        [selMin, scrollIntoView],
    )

    const handleKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            if (editingHeader !== null) return
            // IME 変換中のキー（Enter=確定 等）はグリッド操作に流さない。
            if (e.nativeEvent.isComposing) return
            if (activeCell && onCellKeyDown) {
                const column = columns[activeCell.col]
                if (column) {
                    onCellKeyDown(e, {
                        row: activeCell.row,
                        col: activeCell.col,
                        value: getRawValue(activeCell.row, activeCell.col),
                        column,
                    })
                    if (e.defaultPrevented) return
                }
            }

            const mod = e.ctrlKey || e.metaKey
            if (mod && !editingCell) {
                if (e.key === "a") {
                    e.preventDefault()
                    handleSelectAll()
                    return
                }
                if (e.key === "c" || e.key === "C") {
                    e.preventDefault()
                    // 取得済みセルだけの選択は、await を挟まずその場で書き込む。
                    // await の後だとユーザー操作の有効期限が切れて拒否する環境がある。
                    const tsv = buildTsvFromCache(selRects)
                    if (tsv !== null) {
                        void platform
                            .writeText(tsv)
                            .catch((err) => onError?.(err, { phase: "clipboard" }))
                    } else {
                        void handleCopy()
                    }
                    return
                }
                if (!readOnly && (e.key === "x" || e.key === "X")) {
                    e.preventDefault()
                    const tsv = buildTsvFromCache(selRects)
                    if (tsv !== null) {
                        // 書き込めたときだけ消す（失敗時に消してしまうとデータが消失する）。
                        void platform.writeText(tsv).then(
                            () => clearSelectedCells(),
                            (err) => onError?.(err, { phase: "clipboard" }),
                        )
                    } else {
                        void handleCut()
                    }
                    return
                }
                // Ctrl+V はネイティブ paste イベント（onPaste）で処理する。keydown で
                // preventDefault + readText すると、readText 非対応の Firefox で貼り付け
                // できない。ここでは素通しして paste イベントに任せる。
                if (e.key === "v" || e.key === "V") return
                if (!readOnly && (e.key === "z" || e.key === "Z")) {
                    e.preventDefault()
                    if (e.shiftKey) editBuffer.redo()
                    else editBuffer.undo()
                    return
                }
                if (!readOnly && (e.key === "y" || e.key === "Y")) {
                    e.preventDefault()
                    editBuffer.redo()
                    return
                }
            }

            if (editingCell) {
                if (e.key === "Enter" && !composingRef.current) {
                    e.preventDefault()
                    if (e.altKey && e.target instanceof HTMLTextAreaElement) {
                        // 複数行の編集欄では Alt+Enter で改行する（Excel 同様）。
                        const el = e.target
                        el.setRangeText("\n", el.selectionStart, el.selectionEnd, "end")
                        setEditValue(el.value)
                        return
                    }
                    if (mod) {
                        // Ctrl+Enter は選択中のすべてのセルへ入れ、その場に留まる。
                        if (commitEditValue(editValue, true)) focusProxy()
                        return
                    }
                    // 却下されたらセルに留まる（入力内容はエディタに残る）。
                    if (!commitEdit()) return
                    if (!stepInSelection(editingCell, "column", e.shiftKey)) {
                        moveActive(editingCell.row + (e.shiftKey ? -1 : 1), editingCell.col)
                    }
                    focusProxy()
                } else if (e.key === "Escape") {
                    e.preventDefault()
                    cancelEdit()
                    focusProxy()
                } else if (e.key === "Tab") {
                    e.preventDefault()
                    if (!commitEdit()) return
                    if (!stepInSelection(editingCell, "row", e.shiftKey)) {
                        moveActive(editingCell.row, editingCell.col + (e.shiftKey ? -1 : 1))
                    }
                    focusProxy()
                }
                return
            }

            // 文字キーは IME プロキシ（不可視 textarea）へ入力されるため、扱わない場合でも
            // 既定動作を止める。止めないと打った文字が textarea に溜まり、次の IME 入力の
            // 確定文字列に混ざる。
            const isTypingKey = e.key.length === 1 && !mod && !e.altKey
            if (!activeCell) {
                if (isTypingKey) e.preventDefault()
                return
            }
            // Ctrl+Space / Shift+Space: 選択中の列全体 / 行全体へ広げる。
            if (e.key === " " && !e.altKey && !e.metaKey && e.ctrlKey !== e.shiftKey) {
                e.preventDefault()
                if (total === 0) return
                const { start, end } = activeRange ?? { start: activeCell, end: activeCell }
                if (e.ctrlKey) {
                    colAnchorRef.current = start.col
                    updateActiveSelection(fullCol(start.col, end.col))
                } else {
                    rowAnchorRef.current = start.row
                    updateActiveSelection(fullRow(start.row, end.row))
                }
                return
            }
            if (!readOnly && mod && !e.altKey && !e.shiftKey) {
                const key = e.key.toLowerCase()
                if (key === "d" || key === "r") {
                    e.preventDefault()
                    void fillFromEdge(key === "d" ? "down" : "right")
                    return
                }
                if (key === ";") {
                    // 日付を入れられる列（日付・文字列）でだけ、きょうの日付で編集を始める。
                    e.preventDefault()
                    const type = columns[activeCell.col]?.type ?? "string"
                    if (type === "date" || type === "string") {
                        startEdit(activeCell.row, activeCell.col, todayIso())
                    }
                    return
                }
            }
            // readOnly でもナビゲーションキーは全て使える（編集系のみ抑止）。
            const NAV_KEYS = ["Tab", "Enter", "Home", "End", "PageUp", "PageDown"]
            if (readOnly && !e.key.startsWith("Arrow") && !NAV_KEYS.includes(e.key)) {
                if (isTypingKey) e.preventDefault()
                return
            }
            const { row: r, col: c } = activeCell
            if (e.key === "ArrowDown") {
                e.preventDefault()
                moveByArrow(activeCell, 1, 0, e.shiftKey, mod)
            } else if (e.key === "ArrowUp") {
                e.preventDefault()
                moveByArrow(activeCell, -1, 0, e.shiftKey, mod)
            } else if (e.key === "ArrowRight") {
                e.preventDefault()
                moveByArrow(activeCell, 0, 1, e.shiftKey, mod)
            } else if (e.key === "ArrowLeft") {
                e.preventDefault()
                moveByArrow(activeCell, 0, -1, e.shiftKey, mod)
            } else if (e.key === "Tab") {
                e.preventDefault()
                if (!stepInSelection(activeCell, "row", e.shiftKey)) {
                    moveActive(r, c + (e.shiftKey ? -1 : 1))
                }
            } else if (e.key === "Enter") {
                e.preventDefault()
                if (stepInSelection(activeCell, "column", e.shiftKey)) return
                if (e.shiftKey) moveActive(r - 1, c)
                else if (r >= total - 1) {
                    if (!readOnly) void onAppendRow?.(total, 1)
                } else moveActive(r + 1, c)
            } else if (e.key === "Home") {
                e.preventDefault()
                // Home: 行頭へ。Ctrl+Home はさらに先頭セル(0,0)へ。
                if (mod) moveActive(0, 0)
                else moveActive(r, 0)
            } else if (e.key === "End") {
                e.preventDefault()
                if (mod) moveActive(total - 1, columns.length - 1)
                else moveActive(r, columns.length - 1)
            } else if (e.key === "PageDown") {
                e.preventDefault()
                moveActive(r + Math.floor(viewportHeight / rowHeight), c)
            } else if (e.key === "PageUp") {
                e.preventDefault()
                moveActive(r - Math.floor(viewportHeight / rowHeight), c)
            } else if (!readOnly && e.key === "Delete") {
                // Delete は選択範囲全体をクリアする（Excel 同様。エディタは開かない）。
                e.preventDefault()
                clearSelectedCells()
            } else if (!readOnly && e.key === "Backspace") {
                // Backspace はアクティブセルを空にして編集を開始する（Excel 同様）。
                e.preventDefault()
                startEdit(r, c, "")
            } else if (!readOnly && e.key === "F2") {
                e.preventDefault()
                startEdit(r, c)
            } else if (
                !readOnly &&
                e.key === " " &&
                columns[c]?.type === "boolean" &&
                columnEditable(c, r)
            ) {
                // boolean セルはスペースでトグル（エディタを開かない）。
                e.preventDefault()
                const cur = getRawValue(r, c)
                applyEdits([{ row: r, col: c, oldValue: cur, newValue: cur !== true }])
            } else if (!readOnly && isTypingKey) {
                // 直接入力で編集開始。select/boolean はドロップダウンを開く（文字は使わない）。
                e.preventDefault()
                const type = columns[c]?.type
                if (type === "select" || type === "boolean") startEdit(r, c)
                else startEdit(r, c, e.key)
            }
        },
        [
            editingHeader,
            activeCell,
            onCellKeyDown,
            columns,
            getRawValue,
            editingCell,
            readOnly,
            handleSelectAll,
            handleCopy,
            handleCut,
            buildTsvFromCache,
            selRects,
            platform,
            onError,
            clearSelectedCells,
            editBuffer,
            commitEdit,
            commitEditValue,
            editValue,
            cancelEdit,
            focusProxy,
            moveActive,
            moveByArrow,
            stepInSelection,
            fillFromEdge,
            activeRange,
            updateActiveSelection,
            fullCol,
            fullRow,
            total,
            onAppendRow,
            viewportHeight,
            rowHeight,
            startEdit,
            columnEditable,
            applyEdits,
        ],
    )

    // --- コンテキストメニュー ---
    // 右クリック位置のセルが選択範囲外なら、そのセルを選択してからメニューを開く（Excel 同様。
    // 選択外セルへの「貼り付け」が旧アクティブセルに落ちる事故を防ぐ）。readOnly でも
    // コピー/エクスポートは使えるためメニュー自体は開く。
    const handleCellContextMenu = useCallback(
        (r: number, c: number, e: React.MouseEvent) => {
            e.preventDefault()
            if (editingCell && !commitEdit()) return
            if (!cellInRects(selRects, r, c)) {
                setActiveCell({ row: r, col: c })
                setSelection({ start: { row: r, col: c }, end: { row: r, col: c } })
            }
            setCtxMenu({ x: e.clientX, y: e.clientY })
        },
        [editingCell, commitEdit, selRects, setSelection],
    )
    const handleRowHeaderContextMenu = useCallback(
        (r: number, e: React.MouseEvent) => {
            e.preventDefault()
            if (editingCell && !commitEdit()) return
            const inSelection = selRects.some(
                (rect) =>
                    r >= rect.r1 && r <= rect.r2 && rect.c1 === 0 && rect.c2 === columns.length - 1,
            )
            if (!inSelection) {
                rowAnchorRef.current = r
                setActiveCell({ row: r, col: 0 })
                setSelection(fullRow(r, r))
            }
            setCtxMenu({ x: e.clientX, y: e.clientY })
        },
        [editingCell, commitEdit, selRects, columns.length, setSelection, fullRow],
    )
    // 列見出しの右クリック。選択中の列の上なら選択を保ち、そうでなければその列を選ぶ。
    // 出せる項目が無いとき（対応するコールバックが 1 つも無い）はブラウザのメニューのままにする。
    const canEditColumns = !readOnly && !!(onInsertColumn || onDeleteColumns)
    const hasColMenu = canEditColumns || !!(onHideColumns || onSortChange || onFilterButtonClick)
    const handleColHeaderContextMenu = useCallback(
        (c: number, e: React.MouseEvent) => {
            if (editingHeader !== null || !hasColMenu) return
            e.preventDefault()
            if (editingCell && !commitEdit()) return
            const full = selRects.filter((rect) => rect.r1 === 0 && rect.r2 >= total - 1)
            let cols = [c]
            if (cellInRects(full, 0, c)) {
                cols = columns.map((_, i) => i).filter((i) => cellInRects(full, 0, i))
            } else {
                colAnchorRef.current = c
                setActiveCell({ row: 0, col: c })
                setSelection(fullCol(c, c))
            }
            setCtxMenu(null)
            setSortMenu(null)
            setColMenu({
                col: c,
                cols,
                x: e.clientX,
                y: e.clientY,
                anchor: e.currentTarget.getBoundingClientRect(),
            })
        },
        [
            editingHeader,
            hasColMenu,
            editingCell,
            commitEdit,
            selRects,
            total,
            columns,
            setSelection,
            fullCol,
        ],
    )
    /** メニューからの並べ替え。その列だけの並べ替えに置き換える（方式は保つ）。 */
    const sortByColumn = useCallback(
        (c: number, direction: SortSpec["direction"]) => {
            const name = columns[c]?.name
            if (!name) return
            const mode = activeSortMode(c)
            onSortChange?.([{ column: name, direction, ...(mode ? { mode } : {}) }])
        },
        [columns, activeSortMode, onSortChange],
    )
    const deleteSelectedRows = useCallback(() => {
        if (selRects.length === 0) return
        // 全選択などの巨大な行集合を素朴に列挙するとメモリ/時間を浪費するため抑止する。
        const approxRows = selRects.reduce((sum, rect) => sum + (rect.r2 - rect.r1 + 1), 0)
        if (approxRows > HEAVY_CELL_LIMIT) {
            platform.notify("error", labels.selectionTooLarge)
            return
        }
        const set = new Set<number>()
        for (const rect of selRects) for (let r = rect.r1; r <= rect.r2; r++) set.add(r)
        onDeleteRows?.(Array.from(set).sort((a, b) => a - b))
    }, [selRects, onDeleteRows, platform, labels])

    // --- 命令的ハンドル ---
    useImperativeHandle(
        ref,
        (): VoxSheetHandle => ({
            scrollToRow: (row) => {
                if (bodyRef.current)
                    bodyRef.current.scrollTop = Math.max(0, (row - bodyOffset) * rowHeight)
            },
            scrollToCell: (row, col) => {
                if (bodyRef.current)
                    bodyRef.current.scrollTop = Math.max(0, (row - bodyOffset) * rowHeight)
                let left = 0
                for (let i = 0; i < col; i++) left += getColWidth(i)
                if (bodyRef.current) bodyRef.current.scrollLeft = left
            },
            focusCell: (row, col) => {
                setActiveCell({ row, col })
                setSelection({ start: { row, col }, end: { row, col } })
                focusProxy()
            },
            getSelection: () => selections,
            setSelection: (sel) => {
                setSelections(sel)
                // いまのセルが選択の外に取り残されないようにする。
                const last = sel[sel.length - 1]
                if (!last) setActiveCell(null)
                else if (
                    !activeCell ||
                    !cellInRects([normalizeRect(last)], activeCell.row, activeCell.col)
                ) {
                    setActiveCell({ ...last.start })
                }
            },
            getActiveCell: () => (activeCell ? { ...activeCell } : null),
            getCellValue: (row, col) => {
                if (row < 0 || row >= total || col < 0 || col >= columns.length) return undefined
                const edited = editBuffer.getEditedValue(row, col)
                if (edited !== undefined) return edited
                const loaded = rows.get(row)
                return loaded ? (loaded.values[col] ?? null) : undefined
            },
            startEdit: (row, col) => startEdit(row, col),
            getLocalEdits: () => editBuffer.getLocalEdits(),
            clearLocalEdits: () => editBuffer.clear(),
            undo: () => editBuffer.undo(),
            redo: () => editBuffer.redo(),
            invalidate: () => invalidate(),
        }),
        [
            bodyOffset,
            rowHeight,
            getColWidth,
            selections,
            activeCell,
            rows,
            total,
            columns.length,
            setSelection,
            startEdit,
            editBuffer,
            invalidate,
            focusProxy,
        ],
    )

    // --- レンダリング ---
    const headerWidth = rowHeaderWidth + columns.reduce((sum, _, i) => sum + getColWidth(i), 0)
    const totalHeight = Math.max(0, total - bodyOffset) * rowHeight
    const fillRow = selMin ? selMin.r2 : null
    const fillCol = selMin ? selMin.c2 : null

    // 固定列（先頭 N 列を横スクロール時に左へ固定）。sticky-left で実現する。
    // 本体/固定バンドの行は行ヘッダ込みの座標（colLeft）、ヘッダ列は行ヘッダ分を引いた座標。
    const frozenCols = Math.max(0, Math.min(frozenColumns, columns.length))
    const frozenBodyColStyle = (c: number): CSSProperties | undefined =>
        c < frozenCols ? { position: "sticky", left: colLeft(c), zIndex: 2 } : undefined
    const frozenHeaderColStyle = (c: number): CSSProperties | undefined =>
        c < frozenCols
            ? { position: "sticky", left: colLeft(c) - rowHeaderWidth, zIndex: 3 }
            : undefined

    const iconSize = Math.round(13 * zoom)
    // 並べ替え・絞り込みは読み取り操作なので readOnly でも出す（隠すのは編集系のみ）。
    const renderHeaderActions = (c: number): ReactElement | null => {
        if (!onSortChange && !onFilterButtonClick) return null
        const name = columns[c]?.name ?? ""
        const sortModes = columns[c]?.sortModes
        const sortIndex = sort.findIndex((s) => s.column === name)
        const sortSpec = sortIndex >= 0 ? sort[sortIndex] : undefined
        const filterCount = filters.reduce((n, f) => (f.column === name ? n + 1 : n), 0)
        const hasFilter = filterCount > 0
        const SortIcon = sortSpec
            ? sortSpec.direction === "asc"
                ? icons.sortAscending
                : icons.sortDescending
            : icons.sortUnsorted
        const FilterIcon = hasFilter ? icons.filterActive : icons.filter
        return (
            <span className="vox-header-actions" onMouseDown={(e) => e.stopPropagation()}>
                {onFilterButtonClick && (
                    <button
                        type="button"
                        className="vox-header-btn"
                        title="Filter"
                        aria-label={`Filter ${name}`}
                        onClick={(e) => handleFilterClick(c, e)}
                    >
                        <FilterIcon size={iconSize} />
                        {filterCount > 1 && <sup>{filterCount}</sup>}
                    </button>
                )}
                {onSortChange && (
                    <button
                        type="button"
                        className="vox-header-btn"
                        title="Sort"
                        aria-label={`Sort ${name}`}
                        onClick={(e) => {
                            e.stopPropagation()
                            handleSortClick(c, e.shiftKey)
                        }}
                    >
                        <SortIcon size={iconSize} />
                        {sortSpec && sort.length > 1 && <sup>{sortIndex + 1}</sup>}
                    </button>
                )}
                {onSortChange && sortModes && sortModes.length > 0 && (
                    <button
                        type="button"
                        className="vox-header-btn vox-sort-mode-btn"
                        title={labels.sortOptions}
                        aria-label={`${labels.sortOptions}: ${name}`}
                        onClick={(e) => {
                            e.stopPropagation()
                            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                            setSortMenu({ col: c, x: rect.left, y: rect.bottom })
                        }}
                    >
                        ▾
                    </button>
                )}
            </span>
        )
    }

    // aria-activedescendant 用のアクティブセル ID（インスタンス毎に一意）。
    const instanceId = useId()
    const activeCellId = `${instanceId}-active-cell`
    const gridId = `${instanceId}-grid`

    /**
     * IME プロキシ（不可視の textarea）。非編集時のフォーカスを保持し、composition を
     * 受け取って確定文字列からセル編集を開始する。変換候補ウィンドウがセルの位置に出るよう
     * アクティブセルの上に重ねるため、別スクロール領域である本体と固定行バンドに 1 つずつ置く。
     * フォーカスは focusProxy がアクティブセルの位置に応じて振り分ける。
     */
    const renderImeProxy = (kind: "body" | "band"): ReactElement => {
        const inBand = kind === "band"
        const show =
            activeCell !== null &&
            (inBand ? activeCell.row < bodyOffset : activeCell.row >= bodyOffset)
        const canCompose = (cell: Cell): boolean =>
            !readOnly && !editingCell && columnEditable(cell.col, cell.row)
        return (
            <textarea
                ref={inBand ? bandProxyRef : proxyRef}
                className={
                    "vox-ime-proxy" + (proxyComposing && show ? " vox-ime-proxy--composing" : "")
                }
                tabIndex={-1}
                rows={1}
                // フォーカスはこの textarea にあるため、アクティブセルの読み上げ対象も
                // ここに持たせる（参照先はグリッド本体）。
                aria-controls={gridId}
                aria-activedescendant={activeCell ? activeCellId : undefined}
                style={
                    show && activeCell
                        ? {
                              left: colLeft(activeCell.col),
                              top: (activeCell.row - (inBand ? 0 : bodyOffset)) * rowHeight,
                              width: getColWidth(activeCell.col),
                              height: rowHeight,
                          }
                        : { left: 0, top: 0, width: 1, height: 1 }
                }
                onCompositionStart={(e) => {
                    // 変換前に紛れ込んだ文字を確定文字列へ混ぜない。
                    e.currentTarget.value = ""
                    if (activeCell && canCompose(activeCell)) setProxyComposing(true)
                }}
                onCompositionEnd={(e) => {
                    const text = e.currentTarget.value
                    e.currentTarget.value = ""
                    if (!proxyComposing) return
                    setProxyComposing(false)
                    if (text && activeCell && canCompose(activeCell)) {
                        startEdit(activeCell.row, activeCell.col, text)
                    }
                }}
            />
        )
    }

    /**
     * 列の型に応じたセルエディタ。
     * - select: options のドロップダウン（選択で即コミット）
     * - boolean: true/false/空 のドロップダウン（選択で即コミット）
     * - date: ネイティブ日付ピッカー
     * - number: 数値入力モード（値はテキストとして保持し、パース失敗時は raw フォールバック）
     * - それ以外: テキスト入力
     */
    const renderEditor = (col: (typeof columns)[number]): ReactElement => {
        if (col.type === "select" || col.type === "boolean") {
            const options =
                col.type === "select"
                    ? (col.options ?? [])
                    : [
                          { value: true, label: "true" },
                          { value: false, label: "false" },
                      ]
            return (
                <select
                    ref={(el) => {
                        editInputRef.current = el
                    }}
                    className="vox-cell-input vox-cell-select"
                    value={editValue}
                    onChange={(e) => {
                        setEditValue(e.target.value)
                        commitEditValue(e.target.value)
                        focusProxy()
                    }}
                    onBlur={commitEdit}
                >
                    <option value="" />
                    {options.map((o, i) => (
                        <option key={i} value={String(o.value)}>
                            {o.label ?? String(o.value)}
                        </option>
                    ))}
                </select>
            )
        }
        if (col.wrap && (col.type === undefined || col.type === "string")) {
            // input は改行を保持できないため、折り返す列では textarea を使う。
            return (
                <textarea
                    ref={(el) => {
                        editInputRef.current = el
                    }}
                    className="vox-cell-input vox-cell-textarea"
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    onBlur={commitEdit}
                    onCompositionStart={() => (composingRef.current = true)}
                    onCompositionEnd={() => (composingRef.current = false)}
                />
            )
        }
        return (
            <input
                ref={(el) => {
                    editInputRef.current = el
                }}
                className="vox-cell-input"
                type={col.type === "date" ? "date" : "text"}
                inputMode={col.type === "number" ? "decimal" : undefined}
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                onBlur={commitEdit}
                onCompositionStart={() => (composingRef.current = true)}
                onCompositionEnd={() => (composingRef.current = false)}
            />
        )
    }

    const renderRow = (rowIdx: number, top: number): ReactElement => {
        const entry = rows.get(rowIdx)
        const rowSelected = selRects.some(
            (rect) =>
                rowIdx >= rect.r1 &&
                rowIdx <= rect.r2 &&
                rect.c1 === 0 &&
                rect.c2 === columns.length - 1,
        )
        // ordinal が null（host が明示指定）なら行番号を空欄にする（例: 固定ヘッダ行）。
        // gutter セル自体は描画を維持し（幅/枠線は保つ）、テキストだけ空にする。
        const ordinalValue = entry ? entry.ordinal : rowIdx + 1
        const ordinalText = ordinalValue === null ? "" : Math.floor(ordinalValue).toLocaleString()
        return (
            <div
                key={rowIdx}
                className="vox-row"
                style={{ top, height: rowHeight }}
                role="row"
                aria-rowindex={rowIdx + 2}
            >
                <div
                    className={`vox-row-header${rowSelected ? " vox-row-header--selected" : ""}`}
                    role="rowheader"
                    aria-colindex={1}
                    style={{ width: rowHeaderWidth, height: rowHeight }}
                    onMouseDown={(e) => handleRowHeaderMouseDown(rowIdx, e)}
                    onMouseEnter={() =>
                        isRowDraggingRef.current &&
                        rowAnchorRef.current !== null &&
                        updateActiveSelection(fullRow(rowAnchorRef.current, rowIdx))
                    }
                    onContextMenu={(e) => handleRowHeaderContextMenu(rowIdx, e)}
                >
                    {ordinalText}
                </div>
                {columns.map((col, c) => {
                    const selected = cellInRects(selRects, rowIdx, c)
                    const isActive = activeCell?.row === rowIdx && activeCell?.col === c
                    const isEditing = editingCell?.row === rowIdx && editingCell?.col === c
                    const dirty = editBuffer.isDirty(rowIdx, c)
                    const hit = searchHitSet.has(`${rowIdx}:${c}`)
                    const isCurrent =
                        currentSearchHit?.row === rowIdx && currentSearchHit?.col === c
                    const showFill =
                        !fillDragging &&
                        rowIdx === fillRow &&
                        c === fillCol &&
                        selMin !== null &&
                        !readOnly
                    const isFillPreview =
                        fillDragging &&
                        fillPlan !== null &&
                        rowIdx >= fillPlan.rect.r1 &&
                        rowIdx <= fillPlan.rect.r2 &&
                        c >= fillPlan.rect.c1 &&
                        c <= fillPlan.rect.c2
                    const align = col.align ?? defaultAlign(col.type)
                    // 未取得（フェッチ待ち）の行は、値が空のセルと見分けられるようにする。
                    const pending = !entry && !dirty
                    const cls =
                        "vox-cell" +
                        (pending ? " vox-cell--pending" : "") +
                        (c < frozenCols ? " vox-cell--frozen-col" : "") +
                        (c === frozenCols - 1 ? " vox-cell--frozen-last" : "") +
                        (col.wrap ? " vox-cell--wrap" : "") +
                        (selected ? " vox-cell--selected" : "") +
                        (isActive ? " vox-cell--active" : "") +
                        (dirty ? " vox-cell--dirty" : "") +
                        (isFillPreview ? " vox-cell--selected" : "") +
                        (hit ? " vox-cell--search-hit" : "") +
                        (isCurrent ? " vox-cell--search-current" : "")
                    return (
                        <div
                            key={c}
                            id={isActive ? activeCellId : undefined}
                            className={cls}
                            role="gridcell"
                            aria-selected={selected}
                            aria-colindex={c + 2}
                            style={{
                                width: getColWidth(c),
                                height: rowHeight,
                                justifyContent: alignToJustify(align),
                                ...frozenBodyColStyle(c),
                            }}
                            onMouseDown={(e) => handleCellMouseDown(rowIdx, c, e)}
                            onMouseEnter={() => handleCellMouseEnter(rowIdx, c)}
                            onDoubleClick={() => startEdit(rowIdx, c)}
                            onContextMenu={(e) => handleCellContextMenu(rowIdx, c, e)}
                        >
                            {isEditing ? renderEditor(col) : getCellText(rowIdx, c)}
                            {showFill && (
                                <div
                                    className="vox-fill-handle"
                                    onMouseDown={handleFillHandleMouseDown}
                                    onDoubleClick={handleFillHandleDoubleClick}
                                />
                            )}
                        </div>
                    )
                })}
            </div>
        )
    }

    const bodyRows: ReactElement[] = []
    for (let r = visibleStart; r < visibleEnd; r++) {
        bodyRows.push(renderRow(r, (r - bodyOffset) * rowHeight))
    }

    // 固定バンドの行（先頭 frozenCount 行をバンド内の自然位置に描画）。
    const frozenRowEls: ReactElement[] = []
    for (let r = 0; r < frozenCount; r++) {
        frozenRowEls.push(renderRow(r, r * rowHeight))
    }
    const frozenBandHeight = frozenCount * rowHeight

    const rootStyle: CSSProperties = {
        ["--vox-row-height" as string]: `${rowHeight}px`,
        ["--vox-font-size" as string]: `${fontSize}px`,
        ["--vox-row-header-width" as string]: `${rowHeaderWidth}px`,
        ...style,
    }

    // クリップボード読み取りに対応していない環境（Firefox の navigator.clipboard.readText 等）
    // では、メニューの「貼り付け」は動かないので無効化する（Ctrl+V は paste イベントで動く）。
    const canReadClipboard =
        !!platformOverride?.clipboard?.readText ||
        (typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function")

    const isEmpty = total === 0 && status !== "loading" && status !== "error"
    // 表示できる行が無いままエラーになったときはエラーオーバーレイ（再試行付き）を出す。
    const showError = status === "error" && rows.size === 0
    // 一部のチャンクだけ失敗した場合は、表示済みの行を隠さずに小さな再試行バーを出す
    //（黙って空行のまま放置すると「データが無い」と誤解される）。
    const showErrorBar = status === "error" && rows.size > 0

    return (
        <div
            ref={rootRef}
            id={gridId}
            className={`vox-sheet${className ? ` ${className}` : ""}`}
            data-vox-theme={theme === "system" ? undefined : theme}
            role="grid"
            aria-rowcount={total + 1}
            aria-colcount={columns.length + 1}
            aria-readonly={readOnly}
            aria-activedescendant={activeCell ? activeCellId : undefined}
            tabIndex={0}
            style={rootStyle}
            onKeyDown={handleKeyDown}
            onFocus={(e) => {
                // ルートがフォーカスを得たら IME プロキシへ委譲する（編集中は除く）。
                if (e.target === rootRef.current && !editingCell) focusProxy()
            }}
            onPaste={(e) => {
                // ネイティブ paste イベントで貼り付ける（Firefox 等 readText 非対応環境でも動く）。
                if (readOnly || editingCell || editingHeader !== null) return
                e.preventDefault()
                const text = e.clipboardData.getData("text/plain")
                if (text) void applyPasteText(text)
            }}
        >
            <div
                className={`vox-header-wrap${showColumnLetters ? " vox-header--letters" : ""}`}
                role="presentation"
                style={{ paddingRight: scrollbarWidth }}
                onWheel={handleWheelForward}
            >
                <div
                    className="vox-corner"
                    style={{ width: rowHeaderWidth }}
                    onClick={handleSelectAll}
                />
                <div className="vox-header" ref={headerRef} role="row" aria-rowindex={1}>
                    {columns.map((col, c) => {
                        const colSelected = selRects.some(
                            (rect) =>
                                c >= rect.c1 &&
                                c <= rect.c2 &&
                                rect.r1 === 0 &&
                                rect.r2 === total - 1,
                        )
                        const sortName = col.name
                        const sortSpec = sort.find((s) => s.column === sortName)
                        return (
                            <div
                                key={c}
                                className={
                                    "vox-header-cell" +
                                    (c < frozenCols ? " vox-header-cell--frozen-col" : "") +
                                    (c === frozenCols - 1 ? " vox-header-cell--frozen-last" : "") +
                                    (dragCol === c ? " vox-header-cell--dragging" : "") +
                                    (dropCol === c && dragCol !== null && dragCol !== c
                                        ? dropCol > dragCol
                                            ? " vox-header-cell--drop-after"
                                            : " vox-header-cell--drop"
                                        : "")
                                }
                                role="columnheader"
                                aria-colindex={c + 2}
                                aria-sort={
                                    sortSpec
                                        ? sortSpec.direction === "asc"
                                            ? "ascending"
                                            : "descending"
                                        : "none"
                                }
                                style={{
                                    width: getColWidth(c),
                                    background: colSelected
                                        ? "var(--vox-color-selection-bg)"
                                        : undefined,
                                    ...frozenHeaderColStyle(c),
                                }}
                                onMouseDown={(e) => handleColHeaderMouseDown(c, e)}
                                onMouseEnter={() => handleColHeaderMouseEnter(c)}
                                onContextMenu={(e) => handleColHeaderContextMenu(c, e)}
                            >
                                {showColumnLetters && (
                                    <span className="vox-column-letter" aria-hidden="true">
                                        {columnLetters(c)}
                                    </span>
                                )}
                                {editingHeader === c ? (
                                    <input
                                        ref={headerInputRef}
                                        className="vox-cell-input"
                                        value={headerEditValue}
                                        onChange={(e) => setHeaderEditValue(e.target.value)}
                                        onBlur={commitHeaderEdit}
                                        onMouseDown={(e) => e.stopPropagation()}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault()
                                                commitHeaderEdit()
                                            } else if (e.key === "Escape") {
                                                e.preventDefault()
                                                setEditingHeader(null)
                                            }
                                        }}
                                    />
                                ) : (
                                    <span
                                        className="vox-header-label"
                                        onPointerDown={(e) => handleColPointerDown(c, e)}
                                        onDoubleClick={
                                            onColumnRename
                                                ? (e) => {
                                                      e.stopPropagation()
                                                      startHeaderEdit(c)
                                                  }
                                                : undefined
                                        }
                                    >
                                        {col.name}
                                    </span>
                                )}
                                {renderHeaderActions(c)}
                                <div
                                    className="vox-resize-handle"
                                    onMouseDown={(e) => handleResizeStart(c, e)}
                                    onDoubleClick={(e) => {
                                        e.preventDefault()
                                        e.stopPropagation()
                                        autoFitColumn(c)
                                    }}
                                />
                            </div>
                        )
                    })}
                    {onAddColumn && (
                        <button
                            type="button"
                            className="vox-add-column"
                            title="Add column"
                            onClick={() => onAddColumn(columns.length)}
                        >
                            +
                        </button>
                    )}
                </div>
            </div>

            {frozenCount > 0 && (
                <div
                    className="vox-frozen-band"
                    role="presentation"
                    style={{ height: frozenBandHeight, paddingRight: scrollbarWidth }}
                    onWheel={handleWheelForward}
                >
                    <div className="vox-frozen-scroll" role="presentation" ref={frozenRef}>
                        <div
                            className="vox-frozen-inner"
                            role="presentation"
                            style={{ height: frozenBandHeight, width: headerWidth }}
                        >
                            {frozenRowEls}
                            {selRects
                                .filter((rect) => rect.r1 < frozenCount && rect.c2 >= frozenCols)
                                .map((rect, i) => {
                                    const c1 = Math.max(rect.c1, frozenCols)
                                    return (
                                        <div
                                            key={`fsel-${i}`}
                                            className="vox-selection-outline"
                                            style={{
                                                left: colLeft(c1),
                                                top: rect.r1 * rowHeight,
                                                width:
                                                    colLeft(rect.c2) +
                                                    getColWidth(rect.c2) -
                                                    colLeft(c1),
                                                // バンドを跨ぐ選択はバンド内にクランプして描画する。
                                                height:
                                                    (Math.min(rect.r2, frozenCount - 1) -
                                                        rect.r1 +
                                                        1) *
                                                    rowHeight,
                                            }}
                                        />
                                    )
                                })}
                            {frozenCols > 0 && (
                                <div
                                    className="vox-frozen-outline-layer"
                                    role="presentation"
                                    ref={bandFrozenOutlineRef}
                                >
                                    {selRects
                                        .filter(
                                            (rect) => rect.r1 < frozenCount && rect.c1 < frozenCols,
                                        )
                                        .map((rect, i) => {
                                            const c2 = Math.min(rect.c2, frozenCols - 1)
                                            return (
                                                <div
                                                    key={`fcolsel-${i}`}
                                                    className="vox-selection-outline"
                                                    style={{
                                                        left: colLeft(rect.c1),
                                                        top: rect.r1 * rowHeight,
                                                        width:
                                                            colLeft(c2) +
                                                            getColWidth(c2) -
                                                            colLeft(rect.c1),
                                                        height:
                                                            (Math.min(rect.r2, frozenCount - 1) -
                                                                rect.r1 +
                                                                1) *
                                                            rowHeight,
                                                    }}
                                                />
                                            )
                                        })}
                                </div>
                            )}
                            {renderImeProxy("band")}
                        </div>
                    </div>
                </div>
            )}

            <div className="vox-body" role="presentation" ref={bodyRef} onScroll={handleScroll}>
                <div
                    className="vox-scroll-spacer"
                    role="presentation"
                    style={{ height: totalHeight, width: headerWidth }}
                >
                    {bodyRows}
                    {selRects
                        // 固定バンド内で完結する選択は本体に描かない。跨ぐ場合は本体側の
                        // 行範囲にクランプする（負の top で描画が乱れるのを防ぐ）。
                        // 固定列にかかる部分は下の専用レイヤが描く。
                        .filter((rect) => rect.r2 >= bodyOffset && rect.c2 >= frozenCols)
                        .map((rect, i) => {
                            const r1 = Math.max(rect.r1, bodyOffset)
                            const c1 = Math.max(rect.c1, frozenCols)
                            return (
                                <div
                                    key={`sel-${i}`}
                                    className="vox-selection-outline"
                                    style={{
                                        left: colLeft(c1),
                                        top: (r1 - bodyOffset) * rowHeight,
                                        width:
                                            colLeft(rect.c2) + getColWidth(rect.c2) - colLeft(c1),
                                        height: (rect.r2 - r1 + 1) * rowHeight,
                                    }}
                                />
                            )
                        })}
                    {frozenCols > 0 && (
                        <div
                            className="vox-frozen-outline-layer"
                            role="presentation"
                            ref={bodyFrozenOutlineRef}
                        >
                            {selRects
                                .filter((rect) => rect.r2 >= bodyOffset && rect.c1 < frozenCols)
                                .map((rect, i) => {
                                    const r1 = Math.max(rect.r1, bodyOffset)
                                    const c2 = Math.min(rect.c2, frozenCols - 1)
                                    return (
                                        <div
                                            key={`fcolsel-${i}`}
                                            className="vox-selection-outline"
                                            style={{
                                                left: colLeft(rect.c1),
                                                top: (r1 - bodyOffset) * rowHeight,
                                                width:
                                                    colLeft(c2) +
                                                    getColWidth(c2) -
                                                    colLeft(rect.c1),
                                                height: (rect.r2 - r1 + 1) * rowHeight,
                                            }}
                                        />
                                    )
                                })}
                        </div>
                    )}
                    {renderImeProxy("body")}
                </div>
            </div>

            {/* 取得中に表示できる行が無いとき（初回ロード・ソート/フィルタ再取得で行を破棄した直後）は
                ローディングを出す。total>0 でも rows が空なら「データ無し」に見えるため。
                スクロールでの追加取得（rows は残っている）ではオーバーレイは出さない。 */}
            {status === "loading" && rows.size === 0 && (
                <div className="vox-overlay">
                    {renderLoading ? renderLoading() : labels.loading}
                </div>
            )}
            {isEmpty && (
                <div className="vox-overlay">{renderEmpty ? renderEmpty() : labels.empty}</div>
            )}
            {showError && (
                <div className="vox-overlay vox-overlay--error">
                    <div>{labels.error}</div>
                    <button type="button" className="vox-btn" onClick={() => invalidate()}>
                        {labels.retry}
                    </button>
                </div>
            )}
            {showErrorBar && (
                <div className="vox-error-bar" role="status">
                    <span>{labels.error}</span>
                    <button type="button" className="vox-btn" onClick={() => retryFailed()}>
                        {labels.retry}
                    </button>
                </div>
            )}

            {ctxMenu && (
                <ContextMenu
                    x={ctxMenu.x}
                    y={ctxMenu.y}
                    onClose={() => {
                        setCtxMenu(null)
                        focusProxy()
                    }}
                    items={
                        readOnly
                            ? // readOnly でもコピー/エクスポートは可能（編集系は出さない）。
                              [
                                  {
                                      label: labels.contextCopy,
                                      action: () => void handleCopy(),
                                      disabled: !selMin,
                                  },
                                  {
                                      label: labels.contextExportCsv,
                                      action: () => void handleExportCsv(),
                                      disabled: !selMin,
                                  },
                              ]
                            : [
                                  {
                                      label: labels.contextCut,
                                      action: () => void handleCut(),
                                      disabled: !selMin,
                                  },
                                  {
                                      label: labels.contextCopy,
                                      action: () => void handleCopy(),
                                      disabled: !selMin,
                                  },
                                  {
                                      label: labels.contextPaste,
                                      action: () => void handlePasteFromMenu(),
                                      disabled: !activeCell || !canReadClipboard,
                                  },
                                  {
                                      label: labels.contextExportCsv,
                                      action: () => void handleExportCsv(),
                                      disabled: !selMin,
                                  },
                                  ...(onInsertRow
                                      ? ([
                                            "sep" as const,
                                            {
                                                label: labels.contextInsertRowAbove,
                                                action: () =>
                                                    activeCell &&
                                                    onInsertRow(activeCell.row, "above"),
                                                disabled: !activeCell,
                                            },
                                            {
                                                label: labels.contextInsertRowBelow,
                                                action: () =>
                                                    activeCell &&
                                                    onInsertRow(activeCell.row, "below"),
                                                disabled: !activeCell,
                                            },
                                        ] as const)
                                      : []),
                                  ...(onDeleteRows
                                      ? ([
                                            "sep" as const,
                                            {
                                                label: labels.contextDeleteRows,
                                                action: deleteSelectedRows,
                                                disabled: selRects.length === 0,
                                            },
                                        ] as const)
                                      : []),
                                  "sep" as const,
                                  {
                                      label: labels.contextUndo,
                                      action: () => editBuffer.undo(),
                                      disabled: !editBuffer.canUndo(),
                                  },
                                  {
                                      label: labels.contextRedo,
                                      action: () => editBuffer.redo(),
                                      disabled: !editBuffer.canRedo(),
                                  },
                              ]
                    }
                />
            )}

            {colMenu && columns[colMenu.col] && (
                <ContextMenu
                    x={colMenu.x}
                    y={colMenu.y}
                    onClose={() => {
                        setColMenu(null)
                        focusProxy()
                    }}
                    items={joinMenuGroups([
                        onSortChange
                            ? [
                                  {
                                      label: labels.contextSortAscending,
                                      action: () => sortByColumn(colMenu.col, "asc"),
                                  },
                                  {
                                      label: labels.contextSortDescending,
                                      action: () => sortByColumn(colMenu.col, "desc"),
                                  },
                                  {
                                      label: labels.sortClear,
                                      action: () => clearSortColumn(colMenu.col),
                                      disabled: !sort.some(
                                          (s) => s.column === columns[colMenu.col]?.name,
                                      ),
                                  },
                              ]
                            : [],
                        onFilterButtonClick
                            ? [
                                  {
                                      label: labels.contextFilter,
                                      action: () =>
                                          onFilterButtonClick(colMenu.col, colMenu.anchor),
                                  },
                              ]
                            : [],
                        canEditColumns && onInsertColumn
                            ? [
                                  {
                                      label: labels.contextInsertColumnLeft,
                                      action: () => onInsertColumn(colMenu.col, "left"),
                                  },
                                  {
                                      label: labels.contextInsertColumnRight,
                                      action: () => onInsertColumn(colMenu.col, "right"),
                                  },
                              ]
                            : [],
                        [
                            ...(canEditColumns && onDeleteColumns
                                ? [
                                      {
                                          label: labels.contextDeleteColumns,
                                          action: () => onDeleteColumns(colMenu.cols),
                                      },
                                  ]
                                : []),
                            ...(onHideColumns
                                ? [
                                      {
                                          label: labels.contextHideColumns,
                                          action: () => onHideColumns(colMenu.cols),
                                      },
                                  ]
                                : []),
                        ],
                    ])}
                />
            )}

            {sortMenu &&
                (() => {
                    const col = columns[sortMenu.col]
                    if (!col?.sortModes?.length) return null
                    const active = activeSortMode(sortMenu.col)
                    const sorted = sort.some((s) => s.column === col.name)
                    const items: (CtxItem | "sep")[] = col.sortModes.map((m) => ({
                        label: (m.id === active ? "✓ " : "　") + m.label,
                        action: () => applySortMode(sortMenu.col, m.id),
                    }))
                    if (sorted)
                        items.push("sep", {
                            label: labels.sortClear,
                            action: () => clearSortColumn(sortMenu.col),
                        })
                    return (
                        <ContextMenu
                            x={sortMenu.x}
                            y={sortMenu.y}
                            items={items}
                            onClose={() => {
                                setSortMenu(null)
                                focusProxy()
                            }}
                        />
                    )
                })()}
        </div>
    )
}

const alignToJustify = (align: "left" | "right" | "center"): string =>
    align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start"

type CtxItem = { label: string; action: () => void; disabled?: boolean }

/** 空のグループを除き、グループの間に区切り線を入れる。 */
const joinMenuGroups = (groups: CtxItem[][]): (CtxItem | "sep")[] =>
    groups
        .filter((group) => group.length > 0)
        .flatMap((group, i) => (i > 0 ? ["sep" as const, ...group] : group))

const ContextMenu = ({
    x,
    y,
    items,
    onClose,
}: {
    x: number
    y: number
    items: (CtxItem | "sep")[]
    onClose: () => void
}): ReactElement => {
    const ref = useRef<HTMLDivElement>(null)
    // 画面端でのはみ出しをクランプする（マウント後に実寸で補正）。
    const [pos, setPos] = useState({ x, y })
    useEffect(() => {
        const el = ref.current
        if (!el) return
        const rect = el.getBoundingClientRect()
        const nx = Math.max(0, Math.min(x, window.innerWidth - rect.width - 4))
        const ny = Math.max(0, Math.min(y, window.innerHeight - rect.height - 4))
        // 開き直し（x / y の変化）でも、クランプ不要なら新しい座標をそのまま使う。
        setPos((prev) => (prev.x === nx && prev.y === ny ? prev : { x: nx, y: ny }))
    }, [x, y])
    useEffect(() => {
        const close = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) onClose()
        }
        document.addEventListener("mousedown", close)
        return () => document.removeEventListener("mousedown", close)
    }, [onClose])
    // 開いたら最初の有効項目へフォーカス（Enter で実行、矢印で移動、Esc で閉じる）。
    useEffect(() => {
        const first = ref.current?.querySelector<HTMLButtonElement>(
            ".vox-context-item:not(:disabled)",
        )
        first?.focus()
    }, [])
    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "Escape") {
            e.preventDefault()
            onClose()
            return
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
        e.preventDefault()
        const buttons = Array.from(
            ref.current?.querySelectorAll<HTMLButtonElement>(".vox-context-item:not(:disabled)") ??
                [],
        )
        if (buttons.length === 0) return
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const delta = e.key === "ArrowDown" ? 1 : -1
        const next = buttons[(current + delta + buttons.length) % buttons.length]
        next?.focus()
    }
    return (
        <div
            ref={ref}
            className="vox-context-menu"
            style={{ left: pos.x, top: pos.y }}
            role="menu"
            onKeyDown={handleKeyDown}
        >
            {items.map((item, i) =>
                item === "sep" ? (
                    <div key={i} className="vox-context-separator" />
                ) : (
                    <button
                        key={i}
                        type="button"
                        className="vox-context-item"
                        role="menuitem"
                        disabled={item.disabled}
                        onClick={() => {
                            item.action()
                            onClose()
                        }}
                    >
                        {item.label}
                    </button>
                ),
            )}
        </div>
    )
}

export const VoxSheet = forwardRef<VoxSheetHandle, VoxSheetProps>(VoxSheetInner)
