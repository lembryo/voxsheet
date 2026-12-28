import type { CSSProperties, ReactElement } from "react"
import {
    forwardRef,
    useCallback,
    useEffect,
    useId,
    useImperativeHandle,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react"
import type {
    CellAddress,
    CellEdit,
    CellValue,
    FilterSpec,
    MenuAction,
    MenuContext,
    MenuItem,
    Selection,
    SortSpec,
    VoxSheetHandle,
    VoxSheetProps,
} from "./types"
import type { VisibleRow } from "./hooks/useChunks"
import { invalidationKeyOf, useChunks } from "./hooks/useChunks"
import { useEdgeScroll } from "./hooks/useEdgeScroll"
import { useEditBuffer } from "./hooks/useEditBuffer"
import { useIsomorphicLayoutEffect, useLatest } from "./hooks/useLatest"
import { usePointerDrag } from "./hooks/usePointerDrag"
import { measureMaxElementHeight, scrollScaleOf } from "./core/scroll"
import {
    cellToClipboardText,
    defaultAlign,
    formatCellValue,
    numericValue,
    parseInputValue,
    toDateInputValue,
} from "./core/format"
import type { Rect } from "./core/range"
import {
    cellInRects,
    disjointRects,
    normalizeRect,
    normalizeRects,
    totalCellCount,
} from "./core/range"
import {
    followColumns,
    isWholeColumns,
    isWholeRows,
    kindAfterExtend,
    normalizeSelection,
} from "./core/selection"
import { buildCsv, buildTsv, canJoinRects, parseTsv } from "./core/clipboard"
import { fillSeries } from "./core/series"
import {
    columnLetters,
    findDataEdge,
    isPrintableKey,
    nextCellInRect,
    todayIso,
} from "./core/navigate"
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
/** ドラッグ中にビューポート端でオートスクロールを始める領域(px)と、1 回に動く最大量(px)。 */
const EDGE_SCROLL_ZONE = 24
const EDGE_SCROLL_MAX_SPEED = 32
/** 端のスクロールを始めるまでに、押した位置から端のほうへ動く必要がある距離(px)。 */
const EDGE_SCROLL_THRESHOLD = 10
/** 見出しのボタンにフォーカスがあるときに押しても、フォーカスを表へ移さないキー。 */
const NON_GRID_KEYS = ["Shift", "Control", "Alt", "Meta", "Escape", "ContextMenu"]

/** 選択枠をつかめる縁の幅(px)と、オートフィルの四角のために右下を空けておく長さ(px)。 */
const GRAB_SIZE = 4
const GRAB_CORNER_GAP = 8
/** 表示倍率の範囲・Ctrl+ホイール 1 段の幅・1 段とみなすホイール量(px)。 */
const MIN_ZOOM = 0.5
const MAX_ZOOM = 2
const ZOOM_STEP = 0.1
const ZOOM_WHEEL_DELTA = 50

const clampZoom = (zoom: number): number =>
    Number.isFinite(zoom) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) : 1

/** ブラウザで描いているか。サーバでの描画と、その直後の最初の描画では false。 */
const useIsBrowser = (): boolean =>
    useSyncExternalStore(
        () => () => {},
        () => true,
        () => false,
    )

/** 省略時の既定値。毎回新しい配列にすると、描画のたびに取得し直してしまう。 */
const NO_SORT: SortSpec[] = []
const NO_FILTERS: FilterSpec[] = []

type Cell = { row: number; col: number }

/** 続いた列（行）。 */
type Run = { from: number; count: number }
/** 落とす先。at 番目の列（行）の、手前側か後ろ側（after）か。 */
type DropSide = { at: number; after: boolean }

/** 落とす先を「何番目の手前か」にする。 */
const gapOf = ({ at, after }: DropSide): number => at + (after ? 1 : 0)
/** そこへ落としても並びが変わらないか。 */
const staysInPlace = ({ from, count }: Run, gap: number): boolean =>
    gap >= from && gap <= from + count
const hasModifier = (e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean =>
    e.shiftKey || e.ctrlKey || e.metaKey

const cellToInput = (value: CellValue): string => (value === null ? "" : String(value))
/** IME の変換中のキーか。Safari は変換を確定する Enter を、変換が終わったあとに送ってくる。 */
const isImeKey = (e: React.KeyboardEvent): boolean => e.nativeEvent.isComposing || e.keyCode === 229
const isSameSelection = (a: Selection, b: Selection): boolean =>
    a.kind === b.kind &&
    a.start.row === b.start.row &&
    a.start.col === b.start.col &&
    a.end.row === b.end.row &&
    a.end.col === b.end.col

// 行番号列の自動フィット用の軽量テキスト計測（共有 canvas を使い回す）。
// canvas を使えない環境（SSR 等）では 1 文字あたり fontSize*0.6 で概算する。
let sharedMeasureCanvas: HTMLCanvasElement | null = null
const measureNumberLabel = (label: string, fontSize: number, canMeasure: boolean): number => {
    const font = `${fontSize}px system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`
    if (canMeasure) {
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
        sort = NO_SORT,
        filters = NO_FILTERS,
        search,
        searchHighlights,
        currentSearchHit,
        cutRange,
        renderLoading,
        renderEmpty,
        labels: labelOverrides,
        icons: iconOverrides,
        platform: platformOverride,
        contextMenuItems,
        onSortChange,
        onFilterButtonClick,
        onColumnResize,
        onColumnRename,
        onAddColumn,
        onColumnReorder,
        onColumnsMove: onColumnsMoveProp,
        onRowsMove: onRowsMoveProp,
        onRangeMove: onRangeMoveProp,
        onCut,
        onCutCancel,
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
        "aria-label": ariaLabel,
        "aria-labelledby": ariaLabelledBy,
    } = props

    // 中身を動かす操作なので、readOnly では渡されていないものとして扱う。
    const onColumnsMove = readOnly ? undefined : onColumnsMoveProp
    const onRowsMove = readOnly ? undefined : onRowsMoveProp
    const onRangeMove = readOnly ? undefined : onRangeMoveProp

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
    // サーバでは文字の幅を測れない。最初の描画をサーバと同じ概算にそろえ、そのあとで測る。
    const canMeasure = useIsBrowser()
    const rowHeaderWidth = useMemo(() => {
        if (typeof props.rowHeaderWidth === "number") {
            return Math.max(1, Math.round(props.rowHeaderWidth * zoom))
        }
        if (!autoRowHeaderWidth) return Math.round(DEFAULT_ROW_HEADER_WIDTH * zoom)
        const label = Math.max(0, Math.floor(totalRows)).toLocaleString()
        const textWidth = measureNumberLabel(label, fontSize, canMeasure)
        const width = Math.ceil(textWidth + ROW_HEADER_PADDING * zoom)
        return Math.round(
            Math.min(MAX_ROW_HEADER_WIDTH * zoom, Math.max(MIN_ROW_HEADER_WIDTH * zoom, width)),
        )
    }, [props.rowHeaderWidth, autoRowHeaderWidth, totalRows, fontSize, zoom, canMeasure])

    const rootRef = useRef<HTMLDivElement>(null)
    const bodyRef = useRef<HTMLDivElement>(null)
    const headerRef = useRef<HTMLDivElement>(null)
    const frozenRef = useRef<HTMLDivElement>(null)
    // 固定列にかかる選択枠を入れるレイヤ（本体／固定行バンド）。横スクロール量を
    // transform で打ち消し、sticky な固定列セルと枠がずれないようにする。
    const bodyFrozenOutlineRef = useRef<HTMLDivElement>(null)
    const bandFrozenOutlineRef = useRef<HTMLDivElement>(null)
    // --- IME プロキシ ---
    // グリッド本体（非編集状態）でフォーカスを保持する不可視 textarea。日本語等の IME で
    // セル上から直接入力を始めると composition がここで開始され、compositionend の確定
    // 文字列を初期値としてセルエディタを開く（Excel 同様の直接入力）。ネイティブ paste
    // イベントの受け皿にもなる（Firefox など readText 非対応環境でのペースト）。
    const proxyRef = useRef<HTMLTextAreaElement>(null)
    // 固定行バンドは本体とは別のスクロール領域なので、固定行のセルに重ねるプロキシは
    // バンド側にも必要（frozenRows=0 のときはバンドごと描画されない）。
    const bandProxyRef = useRef<HTMLTextAreaElement>(null)
    const syncFrozenOutlines = useCallback((scrollLeft: number) => {
        const shift = `translateX(${scrollLeft}px)`
        if (bodyFrozenOutlineRef.current) bodyFrozenOutlineRef.current.style.transform = shift
        if (bandFrozenOutlineRef.current) bandFrozenOutlineRef.current.style.transform = shift
        // 固定列のセルに重ねたプロキシも、変換候補がセルからずれないように留める。
        for (const proxy of [proxyRef.current, bandProxyRef.current]) {
            if (proxy) proxy.style.transform = proxy.dataset.frozen ? shift : ""
        }
    }, [])
    // 選択の変化など再レンダー後もレイヤ位置を合わせ直す（スクロール中は handleScroll が担当）。
    useEffect(() => {
        syncFrozenOutlines(bodyRef.current?.scrollLeft ?? 0)
    })
    // scrollTop は「全行を並べたときの位置」。要素の高さの上限を超える表では、実際の
    // スクロール量（el.scrollTop）に scrollScale を掛けた値になる（core/scroll.ts）。
    const [scrollTop, setScrollTop] = useState(0)
    const [viewportHeight, setViewportHeight] = useState(600)
    const [maxElementHeight, setMaxElementHeight] = useState(Infinity)
    const [scrollbarWidth, setScrollbarWidth] = useState(0)

    // 行の高さや倍率が変わっても、見ていた位置（先頭の行と横位置）を保つ。縮んだ直後の要素から
    // 読むと上限で切られた値になるため、最後のスクロール位置を控えておいて計算する。
    const lastScrollRef = useRef({ top: 0, left: 0 })
    const prevScaleRef = useRef({ rowHeight, zoom, scrollScale: 1 })

    // 選択（列の増減の処理から参照するため、列幅より前に宣言する）
    const [selections, setSelections] = useState<Selection[]>([])
    const selectionsRef = useLatest(selections)
    const [activeCell, setActiveCell] = useState<Cell | null>(null)
    const activeCellRef = useLatest(activeCell)
    // ハンドルから選択を決めた回数と、そのうち前回までの描画に反映済みの回数。列の変更と同時に
    // 決められた選択は、変更後の列の位置で渡されているので、列名での追従で上書きしない。
    const pickCountRef = useRef(0)
    const appliedPicksRef = useRef(0)
    const [renderedPicks, setRenderedPicks] = useState(0)
    const markPicked = useCallback(() => {
        pickCountRef.current += 1
        setRenderedPicks(pickCountRef.current)
    }, [])

    /** ドラッグを始めたときのポインタ位置（端のスクロールの判定に使う）。 */
    const dragStartRef = useRef({ x: 0, y: 0 })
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
    // 開いたときの文字列（打ち始めの文字つきで開いたときは null）。変わっていなければ書き込まない。
    const editInitialRef = useRef<string | null>(null)
    const composingRef = useRef(false)
    // 最終行の Enter で行の追加を頼んでいる間の、元のセルと、待つ間に打たれた文字。
    // 待っている間は、続けて頼まない（Enter の押しっぱなしや連打での増えすぎ防止）。
    const appendingRef = useRef<(Cell & { typed: string }) | null>(null)

    // --- ヘッダ名編集 ---
    const [editingHeader, setEditingHeader] = useState<number | null>(null)
    // state と同期するミラー（editingCellRef と同じ理由）。
    const editingHeaderRef = useRef<number | null>(null)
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

    // --- 列・行・範囲のドラッグ移動 ---
    // 落とす先は「どの列（行）の、どちら側か」で持つ。
    const [draggedCols, setDraggedCols] = useState<Run | null>(null)
    const [colDrop, setColDrop] = useState<DropSide | null>(null)
    const [rowDrop, setRowDrop] = useState<DropSide | null>(null)
    const [moveTarget, setMoveTarget] = useState<Rect | null>(null)

    // --- コンテキストメニュー ---
    const [ctxMenu, setCtxMenu] = useState<
        ({ x: number; y: number } & Omit<MenuContext, "selections">) | null
    >(null)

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

    /** 列や行を動かすドラッグを、すべて取り消す（中身は後ろで決める）。 */
    const cancelDragsRef = useRef<() => void>(() => {})

    // --- 列幅（列名キーで記憶し、リネーム後も引き継ぐ） ---
    // colWidths と記憶は倍率 1 のときの幅。画面上の幅は getColWidth で得る。
    const [colWidths, setColWidths] = useState<number[]>([])
    const widthMemoryRef = useRef<Map<string, number>>(new Map())
    const prevNamesRef = useRef<string[] | null>(null)
    useEffect(() => {
        const memory = widthMemoryRef.current
        const prev = prevNamesRef.current
        const names = columns.map((c) => c.name)
        const picked = pickCountRef.current !== appliedPicksRef.current
        if (prev && prev.join("\u0000") !== names.join("\u0000")) {
            // 列の位置で覚えている操作（列名の編集・列幅のドラッグ・開いたメニュー）が、
            // 別の列へ移らないようにする。名前だけが変わった列は、同じ位置のまま続ける。
            const follow = (c: number | null): number | null => {
                if (c === null) return null
                const at = names.indexOf(prev[c] ?? "")
                if (at >= 0) return at
                const renamed = prev.length === names.length && !prev.includes(names[c] ?? "")
                return renamed ? c : null
            }
            editingHeaderRef.current = follow(editingHeaderRef.current)
            setEditingHeader(editingHeaderRef.current)
            setResizingCol(follow)
            setColMenu(null)
            setSortMenu(null)
        }
        if (prev && prev.length !== columns.length) {
            // 列の挿入・削除・非表示: 選択といまのセルを列名で追従させ、無くなった列の分は外す。
            if (!picked) {
                const newIndex = new Map(names.map((n, i) => [n, i]))
                const next = selectionsRef.current.flatMap((sel) => followColumns(sel, prev, names))
                setSelections(next)
                setActiveCell((cell) => {
                    const name = cell ? prev[cell.col] : undefined
                    const c = name === undefined ? undefined : newIndex.get(name)
                    if (cell && c !== undefined) return { row: cell.row, col: c }
                    const last = next[next.length - 1]
                    return last ? { ...last.start } : null
                })
            }
        } else if (prev) {
            const isReorder =
                prev.some((n, i) => n !== names[i]) &&
                [...prev].sort().join("\u0000") === [...names].sort().join("\u0000")
            if (isReorder) {
                // 列の並べ替え: 選択といまのセルは位置で覚えているので、列名で追従させる。
                if (!picked) {
                    const newIndex = new Map(names.map((n, i) => [n, i]))
                    setSelections((sels) => sels.flatMap((sel) => followColumns(sel, prev, names)))
                    setActiveCell((cell) => {
                        const c = cell ? newIndex.get(prev[cell.col] ?? "") : undefined
                        return cell && c !== undefined ? { row: cell.row, col: c } : null
                    })
                }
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
    }, [columns, defaultColumnWidth, selectionsRef])
    // 上の effect より後に置く（同じ描画に含まれる分を、上の effect が見分けられるように）。
    useEffect(() => {
        appliedPicksRef.current = renderedPicks
    }, [renderedPicks])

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
            // 上限は画面の倍率で変わるため、別の画面へ移したときなどに測り直す。
            setMaxElementHeight(measureMaxElementHeight())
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
    const { rows, total, status, loaded, invalidate, retryFailed, fetchRange } = useChunks({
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

    // --- 高さの上限を超える表のスクロール ---
    const totalHeight = Math.max(0, total - bodyOffset) * rowHeight
    const spacerHeight = Math.min(totalHeight, maxElementHeight)
    const scrollScale = scrollScaleOf(totalHeight, spacerHeight, viewportHeight)
    // 本体の要素の中で、行の位置から差し引く量。縮めていなければ 0。
    const scrollShift = scrollScale === 1 ? 0 : scrollTop - scrollTop / scrollScale
    /** 全行を並べたときの位置で、いまのスクロール位置を読む / 設定する。 */
    const getBodyTop = useCallback(
        (): number => (bodyRef.current?.scrollTop ?? 0) * scrollScale,
        [scrollScale],
    )
    const setBodyTop = useCallback(
        (top: number) => {
            if (bodyRef.current) bodyRef.current.scrollTop = Math.max(0, top) / scrollScale
        },
        [scrollScale],
    )
    useIsomorphicLayoutEffect(() => {
        const prev = prevScaleRef.current
        if (
            prev.rowHeight === rowHeight &&
            prev.zoom === zoom &&
            prev.scrollScale === scrollScale
        ) {
            return
        }
        prevScaleRef.current = { rowHeight, zoom, scrollScale }
        const el = bodyRef.current
        if (!el) return
        const { top, left } = lastScrollRef.current
        setBodyTop((top / prev.rowHeight) * rowHeight)
        el.scrollLeft = (left / prev.zoom) * zoom
        lastScrollRef.current = { top: getBodyTop(), left: el.scrollLeft }
        setScrollTop(getBodyTop())
    }, [rowHeight, zoom, scrollScale, getBodyTop, setBodyTop])

    // 非同期処理（貼り付け時の行追加待ち）から最新の総行数を見るためのミラー。
    const totalRef = useLatest(total)

    /**
     * ホストが行を追加して総行数が needed 以上になるまで待つ。
     * 増えないまま上限に達したら、そのときの総行数を返す（呼び出し側ではみ出し分を切る）。
     */
    const waitForTotal = useCallback(
        (needed: number): Promise<number> => {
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
        },
        [totalRef],
    )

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
    // 見出しから変えた列名。その改名だけが反映されたときは行の並びが変わらないので、
    // 未保存の編集を残す（改名後のキーを先に計算しておき、一致したら改名とみなす）。
    const renameKeysRef = useRef<string[]>([])
    useEffect(() => {
        const prevKey = prevEditKeyRef.current
        if (prevKey !== null && prevKey !== editInvalidationKey) {
            if (!renameKeysRef.current.includes(editInvalidationKey)) {
                editBuffer.clear()
                // 開いたままのエディタは、結果セットが入れ替わると別レコードの上に残ってしまう。
                // そのまま確定すると誤ったレコードへ書き込むので閉じる。
                editingCellRef.current = null
                setEditingCell(null)
                // ドラッグ中なら、つかんだ列や行の位置も変わっているのでやめる。
                cancelDragsRef.current()
            }
            renameKeysRef.current = []
        }
        prevEditKeyRef.current = editInvalidationKey
    }, [editInvalidationKey, editBuffer])

    // 待ち時間のある操作の前後で比べて、行の並びが変わっていないか確かめるためのキー。
    // 貼り付けの行追加待ちでは queryKey を除いたほうを使う。行を足したホストが取り直しの
    // ために queryKey を変えることがあり、並びが変わったとは限らないため。
    const resultKeyRef = useLatest(editInvalidationKey)
    const orderKeyRef = useLatest(invalidationKeyOf(columns, sort, filters, search, undefined))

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

    const editToolsRef = useLatest({ getRawValue, applyEdits })
    // --- 選択 ---
    const selRects = useMemo(() => normalizeRects(selections), [selections])
    const selMin = selRects.length > 0 ? selRects[selRects.length - 1]! : null
    const activeRange = selections.length > 0 ? selections[selections.length - 1]! : null

    const setSelection = useCallback((sel: Selection | null) => {
        setSelections(sel ? [sel] : [])
    }, [])
    const updateActiveSelection = useCallback((sel: Selection) => {
        setSelections((prev) => {
            const last = prev[prev.length - 1]
            // ドラッグ中は同じ範囲で何度も呼ばれるので、変わらなければ通知も描画もしない。
            if (last && isSameSelection(last, sel)) return prev
            return [...prev.slice(0, -1), sel]
        })
    }, [])
    // いまのセルの通知。同じ位置を選び直しただけでは呼ばない。
    const notifiedActiveRef = useRef<Cell | null>(null)
    const onActiveCellChangeRef = useLatest(onActiveCellChange)
    useEffect(() => {
        const prev = notifiedActiveRef.current
        if (prev?.row === activeCell?.row && prev?.col === activeCell?.col) return
        notifiedActiveRef.current = activeCell
        onActiveCellChangeRef.current?.(activeCell ? { ...activeCell } : null)
    }, [activeCell, onActiveCellChangeRef])

    // 絞り込みなどで行が減ったら、存在しない行の選択といまのセルを外す（残すと、見えない行へ
    // 入力や貼り付けができてしまう）。件数が分かるまでは判断しない。
    useEffect(() => {
        if (!loaded) return
        const inside = (cell: Cell): boolean => cell.row < total
        const current = selectionsRef.current
        let next = current
        if (!current.every((sel) => inside(sel.start) && inside(sel.end))) {
            next = current.flatMap((sel) =>
                Math.min(sel.start.row, sel.end.row) >= total
                    ? []
                    : [
                          {
                              ...sel,
                              start: { ...sel.start, row: Math.min(sel.start.row, total - 1) },
                              end: { ...sel.end, row: Math.min(sel.end.row, total - 1) },
                          },
                      ],
            )
            // 件数の確定（外部のデータ）に合わせて一度だけ直す。
            setSelections(next)
        }
        setActiveCell((cell) => {
            if (!cell || inside(cell)) return cell
            const last = next[next.length - 1]
            return last ? { ...last.start } : null
        })
        // 編集中の行が無くなったら、存在しない行へ書き込まないように閉じる。
        if (editingCellRef.current && editingCellRef.current.row >= total) {
            editingCellRef.current = null
            setEditingCell(null)
            proxyRef.current?.focus({ preventScroll: true })
        }
    }, [loaded, total, selectionsRef])

    /**
     * Ctrl+クリックで範囲を足す。同じ範囲がすでに選ばれていれば外す（Excel 同様）。
     * 足したら true（続けてドラッグで広げられる）。
     */
    const toggleSelection = useCallback(
        (sel: Selection): boolean => {
            const rest = selections.filter((s) => !isSameSelection(normalizeSelection(s), sel))
            const last = rest[rest.length - 1]
            if (rest.length === selections.length) {
                setSelections([...selections, sel])
                setActiveCell(sel.start)
                return true
            }
            // 最後の 1 つは外さない。
            if (last) {
                setSelections(rest)
                setActiveCell(last.start)
            }
            return false
        },
        [selections],
    )

    const [proxyComposing, setProxyComposing] = useState(false)
    const [focusWithin, setFocusWithin] = useState(false)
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

    // --- 編集可否 ---
    const columnEditable = useCallback(
        (c: number, r: number): boolean => {
            const column = columns[c]
            if (readOnly || !column) return false
            const e = column.editable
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

    // --- 選択の通知 ---
    const onSelectionChangeRef = useLatest(onSelectionChange)
    useEffect(() => {
        onSelectionChangeRef.current?.(selections)
    }, [selections, onSelectionChangeRef])

    // --- 選択統計 ---
    // コールバックは ref 経由で呼ぶ。effect の依存に入れると、その場で書いた関数の中で state を
    // 更新するホストで無限に再描画する。
    const onSelectionStatsRef = useLatest(onSelectionStats)
    useEffect(() => {
        const notifyStats = onSelectionStatsRef.current
        if (!notifyStats) return
        if (selRects.length === 0) {
            notifyStats(null)
            return
        }
        const rects = disjointRects(selRects)
        const count = totalCellCount(rects)
        if (count > HEAVY_CELL_LIMIT) {
            notifyStats({ count, numericCount: 0, sum: null, average: null, partial: true })
            return
        }
        let numericCount = 0
        let sum = 0
        // 未取得（キャッシュ外）の行は値が分からないため集計から除外し、partial で明示する
        //（未取得を null 扱いで合算すると誤った合計/平均を無音で返してしまう）。
        let partial = false
        for (const rect of rects) {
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
        notifyStats({
            count,
            numericCount,
            sum: numericCount > 0 ? sum : null,
            average: numericCount > 0 ? sum / numericCount : null,
            partial: partial || undefined,
        })
    }, [selRects, rows, editBuffer.version, onSelectionStatsRef, getRawValue])

    // --- スクロール（横方向はヘッダ/固定行へ同期） ---
    // scrollTop state は可視範囲（行 index）の算出にしか使わないため、行境界を跨いだときだけ
    // 更新する。ピクセル単位で毎スクロールイベント再レンダーすると、可視セル全体の再構築が
    // フレーム毎に走り列数が多いときに 60fps を割る。
    const handleScroll = useCallback(() => {
        const body = bodyRef.current
        if (!body) return
        const st = getBodyTop()
        lastScrollRef.current = { top: st, left: body.scrollLeft }
        if (headerRef.current) headerRef.current.scrollLeft = body.scrollLeft
        if (frozenRef.current) frozenRef.current.scrollLeft = body.scrollLeft
        syncFrozenOutlines(body.scrollLeft)
        // 縮めているときは行の位置がスクロール量で決まるので、毎回更新する。
        setScrollTop((prev) =>
            scrollScale === 1 && Math.floor(st / rowHeight) === Math.floor(prev / rowHeight)
                ? prev
                : st,
        )
    }, [rowHeight, scrollScale, getBodyTop, syncFrozenOutlines])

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
            setBodyTop(getBodyTop() + e.deltaY * vScale)
            body.scrollLeft += e.deltaX * hScale
        },
        [rowHeight, getBodyTop, setBodyTop],
    )
    // 縮めているときは、そのままだとホイール 1 段で scrollScale 倍の行が流れてしまう。
    useEffect(() => {
        const el = bodyRef.current
        if (!el || scrollScale === 1) return
        const onWheel = (e: WheelEvent) => {
            if (e.ctrlKey || e.shiftKey || e.deltaY === 0) return
            e.preventDefault()
            const unit = e.deltaMode === 1 ? rowHeight : e.deltaMode === 2 ? el.clientHeight : 1
            setBodyTop(getBodyTop() + e.deltaY * unit)
            el.scrollLeft += e.deltaX * unit
        }
        el.addEventListener("wheel", onWheel, { passive: false })
        return () => el.removeEventListener("wheel", onWheel)
    }, [scrollScale, rowHeight, getBodyTop, setBodyTop])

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
            if (r < 0 || r >= total || !columnEditable(c, r)) return
            setCtxMenu(null)
            editingCellRef.current = { row: r, col: c }
            setEditingCell({ row: r, col: c })
            // 直接入力／IME で開いたとき（initial あり）は全選択しない。全選択すると次に打った
            // 文字が最初の 1 文字を置き換えてしまう（F2・ダブルクリックは従来どおり全選択）。
            editSelectAllRef.current = initial === undefined
            // epoch ミリ秒でも input[type="date"] が初期値を表示できるよう正規化する。
            const current =
                columns[c]?.type === "date"
                    ? toDateInputValue(getRawValue(r, c))
                    : cellToInput(getRawValue(r, c))
            editInitialRef.current = initial === undefined ? current : null
            setEditValue(initial ?? current)
        },
        [columnEditable, columns, getRawValue, total],
    )
    /**
     * 文字を打って編集を始める。文字列・数値の列は打った文字から始める。選択肢・真偽値・日付の
     * 入力欄は文字を受け取れない（値として保存すると壊れる）ので、いまの値で開く。
     */
    const startTyping = useCallback(
        (r: number, c: number, text: string) => {
            // 新しい行を待っている間の文字は、入れたばかりの値を上書きせず、新しい行へ入れる。
            const waiting = appendingRef.current
            if (waiting && waiting.row === r && waiting.col === c) {
                waiting.typed += text
                return
            }
            const type = columns[c]?.type
            const picker = type === "select" || type === "boolean" || type === "date"
            startEdit(r, c, picker ? undefined : text)
        },
        [columns, startEdit],
    )
    /** ダブルクリックで編集を始める。編集中（値を却下されて残っているときも）なら何もしない。 */
    const startEditByClick = useCallback(
        (r: number, c: number) => {
            if (!editingCellRef.current) startEdit(r, c)
        },
        [startEdit],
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
            // 日付が途中までしか入っていないと、入力欄の値は空になる。消したのとは区別する。
            const input = editInputRef.current
            if (input instanceof HTMLInputElement && input.validity.badInput) {
                return reject(labels.invalidValue)
            }
            // 開いて閉じただけなら書き込まない。編集欄の文字列は元の値と同じとは限らず
            //（日時の時刻、null と空文字など）、書き込むと値が変わってしまう。
            const untouched = raw === editInitialRef.current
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
                if (untouched && target === targets[0]) continue
                const targetColumn = columns[target.col]!
                const oldValue = getRawValue(target.row, target.col)
                const newValue = parseInputValue(
                    raw,
                    targetColumn.type,
                    targetColumn.options,
                    oldValue,
                )
                const result = targetColumn.validate?.(newValue, { row: target.row })
                if (result === false) return reject(labels.invalidValue)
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
    /** 編集欄からフォーカスが外れたら確定する。別のウィンドウへ移っただけなら、そのまま残す。 */
    const handleEditorBlur = useCallback(
        (e: React.FocusEvent) => {
            if (document.activeElement !== e.currentTarget) commitEdit()
        },
        [commitEdit],
    )

    // --- 行全体・列全体の選択 ---
    const fullRow = useCallback(
        (a: number, b: number): Selection => ({
            start: { row: a, col: 0 },
            end: { row: b, col: columns.length - 1 },
            kind: "rows",
        }),
        [columns.length],
    )
    const fullCol = useCallback(
        (a: number, b: number): Selection => ({
            start: { row: 0, col: a },
            end: { row: total - 1, col: b },
            kind: "columns",
        }),
        [total],
    )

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
                const cell = { row: r, col: c }
                if (!toggleSelection({ start: cell, end: cell })) return
            } else {
                setActiveCell({ row: r, col: c })
                setSelection({ start: { row: r, col: c }, end: { row: r, col: c } })
            }
            isDraggingRef.current = true
            dragStartRef.current = { x: e.clientX, y: e.clientY }
        },
        [activeCell, editingCell, commitEdit, setSelection, updateActiveSelection, toggleSelection],
    )

    const handleCellMouseEnter = useCallback(
        (r: number, c: number) => {
            if (isDraggingRef.current && activeCell) {
                updateActiveSelection({ start: activeCell, end: { row: r, col: c } })
            }
            if (isRowDraggingRef.current && rowAnchorRef.current !== null) {
                updateActiveSelection(fullRow(rowAnchorRef.current, r))
            }
            if (fillDragging) setFillTarget({ row: r, col: c })
        },
        [activeCell, fillDragging, fullRow, updateActiveSelection],
    )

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
    /** 表の左端からの x（行番号列込み）を列 index にする。固定列はスクロールしない。 */
    const colAtViewX = useCallback(
        (x: number): number => {
            const frozenRight = colLeft(Math.max(0, Math.min(frozenColumns, columns.length)))
            return colAtX(x < frozenRight ? x : x + (bodyRef.current?.scrollLeft ?? 0))
        },
        [colAtX, colLeft, columns.length, frozenColumns],
    )
    /** 画面上の x から列 index を求める（固定列はスクロールしない）。 */
    const colAtClientX = useCallback(
        (clientX: number): number => {
            const left = headerRef.current?.getBoundingClientRect().left ?? 0
            return colAtViewX(Math.max(0, clientX - left) + rowHeaderWidth)
        },
        [colAtViewX, rowHeaderWidth],
    )
    /** 画面上の y を行の位置にする。小数部は行の中での位置（0.5 が真ん中）。 */
    const rowPosAt = useCallback(
        (clientY: number): number => {
            const body = bodyRef.current?.getBoundingClientRect()
            const band = frozenRef.current?.getBoundingClientRect()
            if (!body) return 0
            const last = Math.max(0, total - 1)
            if (band && (clientY < body.top || total <= bodyOffset)) {
                const y = Math.max(0, clientY - band.top) / rowHeight
                return Math.min(y, Math.min(bodyOffset - 1, last) + 0.99)
            }
            const y = Math.max(0, clientY - body.top) + getBodyTop()
            return Math.min(y / rowHeight + bodyOffset, last + 0.99)
        },
        [bodyOffset, getBodyTop, rowHeight, total],
    )

    // --- ドラッグ中のエッジオートスクロール ---
    /**
     * 端の近くまで来ていたら、その方向へ本体をスクロールする。null の方向は動かさない。
     * scroll が false なら端にいるかだけを、true なら実際に動いたかを返す。
     */
    const scrollAtEdge = useCallback(
        (
            clientX: number | null,
            clientY: number | null,
            scroll: boolean,
            // 見出しを動かすときの左端は、行番号の右（その左に列は無い）。
            minX?: number,
        ): boolean => {
            const el = bodyRef.current
            if (!el) return false
            const rect = el.getBoundingClientRect()
            const left = minX ?? rect.left
            const start = dragStartRef.current
            // 押した位置からその端のほうへ動いたときだけスクロールする（端の行をクリックした
            // だけで、手ぶれによりずれるのを防ぐ）。
            const speed = (pos: number, from: number, min: number, max: number): number => {
                const above = min + EDGE_SCROLL_ZONE - pos
                const below = pos - (max - EDGE_SCROLL_ZONE)
                if (above > 0 && pos < from - EDGE_SCROLL_THRESHOLD) {
                    return -Math.min(EDGE_SCROLL_MAX_SPEED, above / 2)
                }
                if (below > 0 && pos > from + EDGE_SCROLL_THRESHOLD) {
                    return Math.min(EDGE_SCROLL_MAX_SPEED, below / 2)
                }
                return 0
            }
            const dx = clientX === null ? 0 : speed(clientX, start.x, left, rect.right)
            let dy = clientY === null ? 0 : speed(clientY, start.y, rect.top, rect.bottom)
            // 固定行の中で始めたドラッグや、これ以上戻れないときは、上へはスクロールしない。
            if (dy < 0 && (start.y < rect.top || el.scrollTop <= 0)) dy = 0
            if (!scroll) return dx !== 0 || dy !== 0
            const { scrollLeft, scrollTop } = el
            if (dx !== 0) el.scrollLeft += dx
            if (dy !== 0) setBodyTop(getBodyTop() + dy)
            return el.scrollLeft !== scrollLeft || el.scrollTop !== scrollTop
        },
        [getBodyTop, setBodyTop],
    )
    // ビューポート端へ近づいたら本体をスクロールし、ポインタ座標から対象セルを算出して
    // 選択/フィルターゲットを更新する（mouseenter はスクロールで新しく現れたセルには
    // 発火しないため、座標からの算出が必要）。
    const edgeScroll = useEdgeScroll()
    const stepDragRef = useLatest((clientX: number, clientY: number, scroll: boolean): boolean => {
        const el = bodyRef.current
        const byRow = isRowDraggingRef.current
        const byColumn = isColDraggingRef.current
        const dragging = isDraggingRef.current || byRow || byColumn || fillDraggingRef.current
        if (!dragging || !el) return false
        // 行全体・列全体の選択では、選ぶ向きにだけスクロールする。
        const x = byRow ? null : clientX
        const y = byColumn ? null : clientY
        const minX = byColumn ? headerRef.current?.getBoundingClientRect().left : undefined
        // 端にいないときの選択は、各セルの mouseenter に任せる。
        if (!scrollAtEdge(x, y, false, minX)) return false
        const top = el.scrollTop
        const more = !scroll || scrollAtEdge(x, y, true, minX)
        if (byColumn && colAnchorRef.current !== null) {
            updateActiveSelection(fullCol(colAnchorRef.current, colAtClientX(clientX)))
            return more
        }
        // ポインタ位置のセルを算出する。固定行の上で横へだけ動かしているときは固定行を指す。
        const rect = el.getBoundingClientRect()
        const band = frozenRef.current?.getBoundingClientRect()
        const inBand = band !== undefined && el.scrollTop === top && clientY < rect.top
        const offset = inBand
            ? clientY - band.top
            : Math.max(0, clientY - rect.top) + getBodyTop() + bodyOffset * rowHeight
        const row = Math.max(
            inBand ? 0 : bodyOffset,
            Math.min(total - 1, Math.floor(offset / rowHeight)),
        )
        const col = Math.max(
            0,
            Math.min(columns.length - 1, colAtViewX(Math.max(0, clientX - rect.left))),
        )
        if (isDraggingRef.current && activeCell) {
            updateActiveSelection({ start: activeCell, end: { row, col } })
        } else if (byRow && rowAnchorRef.current !== null) {
            updateActiveSelection(fullRow(rowAnchorRef.current, row))
        } else if (fillDraggingRef.current) {
            setFillTarget({ row, col })
        }
        return more
    })
    useEffect(() => {
        const onMove = ({ clientX, clientY }: MouseEvent) =>
            edgeScroll.move((scroll) => stepDragRef.current(clientX, clientY, scroll))
        window.addEventListener("mousemove", onMove)
        return () => window.removeEventListener("mousemove", onMove)
    }, [edgeScroll, stepDragRef])

    // --- 列・行のドラッグ移動（並びの反映はホスト＝controlled） ---
    /** 行や範囲を動かすときの縦方向。固定行の上にいるときは、固定行を指しているので動かさない。 */
    const edgeYOf = (clientY: number): number | null => {
        const top = bodyRef.current?.getBoundingClientRect().top ?? 0
        return frozenRef.current && clientY < top ? null : clientY
    }
    // つかんだ列（行）。kept は、選択済みの列をつかんだので選択を変えずにいる印。
    const grabbedColsRef = useRef<Run & { at: number; kept: boolean }>({
        at: 0,
        from: 0,
        count: 1,
        kept: false,
    })
    const grabbedRowsRef = useRef<Run & { at: number }>({ at: 0, from: 0, count: 1 })
    /** 落とす先の列と、その左右どちら側か。 */
    const colDropAt = (clientX: number): DropSide => {
        const at = colAtClientX(clientX)
        // onColumnReorder は「移動後の位置」を渡すので、入る側はつかんだ列との前後で決まる。
        if (!onColumnsMove) return { at, after: at > grabbedColsRef.current.at }
        const scrolled = at < frozenColumns ? 0 : (bodyRef.current?.scrollLeft ?? 0)
        const left =
            (headerRef.current?.getBoundingClientRect().left ?? 0) +
            colLeft(at) -
            rowHeaderWidth -
            scrolled
        return { at, after: clientX > left + getColWidth(at) / 2 }
    }
    const colDrag = usePointerDrag({
        onMove: (e, scroll) => {
            setDraggedCols(grabbedColsRef.current)
            const minX = headerRef.current?.getBoundingClientRect().left
            const atEdge = scrollAtEdge(e.clientX, null, scroll, minX)
            const drop = colDropAt(e.clientX)
            setColDrop(staysInPlace(grabbedColsRef.current, gapOf(drop)) ? null : drop)
            return atEdge
        },
        onDrop: (e) => {
            const { at, from, count } = grabbedColsRef.current
            const drop = colDropAt(e.clientX)
            if (!onColumnsMove) {
                if (drop.at !== at) onColumnReorder?.(at, drop.at)
                return
            }
            const gap = gapOf(drop)
            if (!staysInPlace({ from, count }, gap)) onColumnsMove(from, count, gap)
        },
        onClick: () => {
            const { at, kept } = grabbedColsRef.current
            if (!kept) return
            colAnchorRef.current = at
            setActiveCell({ row: 0, col: at })
            setSelection(fullCol(at, at))
        },
        onEnd: () => {
            setDraggedCols(null)
            setColDrop(null)
        },
    })
    const handleColPointerDown = (c: number, e: React.PointerEvent) => {
        if (e.button !== 0 || e.pointerType === "touch") return
        if (!onColumnsMove) {
            if (!onColumnReorder) return
            grabbedColsRef.current = { at: c, from: c, count: 1, kept: false }
        } else {
            // Shift・Ctrl は選択を足す操作なので、つかまない。
            if (hasModifier(e)) return
            const sel = selections.length === 1 ? selections[0]! : null
            const rect = sel && isWholeColumns(sel, total) ? normalizeRect(sel) : null
            const kept = rect !== null && c >= rect.c1 && c <= rect.c2
            const { c1, c2 } = kept ? rect : { c1: c, c2: c }
            grabbedColsRef.current = { at: c, from: c1, count: c2 - c1 + 1, kept }
        }
        dragStartRef.current = { x: e.clientX, y: e.clientY }
        colDrag.start(e, "x")
    }

    const rowDropAt = (clientY: number): DropSide => {
        const pos = rowPosAt(clientY)
        return { at: Math.floor(pos), after: pos % 1 >= 0.5 }
    }
    const rowDrag = usePointerDrag({
        onMove: (e, scroll) => {
            const atEdge = scrollAtEdge(null, edgeYOf(e.clientY), scroll)
            const drop = rowDropAt(e.clientY)
            setRowDrop(staysInPlace(grabbedRowsRef.current, gapOf(drop)) ? null : drop)
            return atEdge
        },
        onDrop: (e) => {
            const { from, count } = grabbedRowsRef.current
            const gap = gapOf(rowDropAt(e.clientY))
            if (!staysInPlace({ from, count }, gap)) onRowsMove?.(from, count, gap)
        },
        onClick: () => {
            const { at } = grabbedRowsRef.current
            rowAnchorRef.current = at
            setActiveCell({ row: at, col: 0 })
            setSelection(fullRow(at, at))
        },
        onEnd: () => setRowDrop(null),
    })
    // 行番号のドラッグは範囲選択なので、移動になるのは選択済みの行をつかんだときだけ。
    const handleRowPointerDown = (r: number, e: React.PointerEvent) => {
        if (!onRowsMove || e.button !== 0 || e.pointerType === "touch" || hasModifier(e)) return
        const sel = selections.length === 1 ? selections[0]! : null
        if (!sel || !isWholeRows(sel, columns.length)) return
        const { r1, r2 } = normalizeRect(sel)
        if (r < r1 || r > r2) return
        grabbedRowsRef.current = { at: r, from: r1, count: r2 - r1 + 1 }
        dragStartRef.current = { x: e.clientX, y: e.clientY }
        rowDrag.start(e, "y")
    }

    // --- 選択枠のドラッグ移動 ---
    const grabbedRangeRef = useRef<{ from: Selection; offset: Cell } | null>(null)
    const cellAtPoint = (e: { clientX: number; clientY: number }): Cell => {
        const left = bodyRef.current?.getBoundingClientRect().left ?? 0
        return {
            row: Math.floor(rowPosAt(e.clientY)),
            col: colAtViewX(Math.max(0, e.clientX - left)),
        }
    }
    /** 移動先の範囲。表の外へははみ出さない。 */
    const moveTargetAt = (e: PointerEvent): Rect | null => {
        if (!grabbedRangeRef.current) return null
        const { from, offset } = grabbedRangeRef.current
        const height = from.end.row - from.start.row
        const width = from.end.col - from.start.col
        const cell = cellAtPoint(e)
        const r1 = Math.max(0, Math.min(total - 1 - height, cell.row - offset.row))
        const c1 = Math.max(0, Math.min(columns.length - 1 - width, cell.col - offset.col))
        return { r1, r2: r1 + height, c1, c2: c1 + width }
    }
    const rangeDrag = usePointerDrag({
        onMove: (e, scroll) => {
            const atEdge = scrollAtEdge(e.clientX, edgeYOf(e.clientY), scroll)
            setMoveTarget(moveTargetAt(e))
            return atEdge
        },
        onDrop: (e) => {
            const from = grabbedRangeRef.current?.from
            const to = moveTargetAt(e)
            if (!from || !to || (to.r1 === from.start.row && to.c1 === from.start.col)) return
            onRangeMove?.(from, { row: to.r1, col: to.c1 }, e.ctrlKey || e.metaKey)
        },
        onEnd: () => setMoveTarget(null),
    })
    useEffect(() => {
        cancelDragsRef.current = () => {
            colDrag.cancel()
            rowDrag.cancel()
            rangeDrag.cancel()
        }
    }, [colDrag, rowDrag, rangeDrag])
    const handleRangePointerDown = (e: React.PointerEvent) => {
        const sel = selections[0]
        if (!sel || e.button !== 0 || e.pointerType === "touch" || e.shiftKey) return
        const from = normalizeSelection(sel)
        const cell = cellAtPoint(e)
        // つかんだセルがポインタの下に残るように、左上からの距離を覚える。
        const within = (n: number, min: number, max: number) =>
            Math.min(max, Math.max(min, n)) - min
        grabbedRangeRef.current = {
            from,
            offset: {
                row: within(cell.row, from.start.row, from.end.row),
                col: within(cell.col, from.start.col, from.end.col),
            },
        }
        dragStartRef.current = { x: e.clientX, y: e.clientY }
        rangeDrag.start(e, "both")
    }

    // --- 行ヘッダ（行全体の選択） ---
    const handleRowHeaderMouseDown = useCallback(
        (r: number, e: React.MouseEvent) => {
            if (editingCell && !commitEdit()) {
                e.preventDefault()
                rowDrag.cancel()
                return
            }
            if (e.button !== 0) return
            setCtxMenu(null)
            // 選択済みの行をつかんだ。動かさずに離したときに、その行だけの選択にする。
            if (rowDrag.isActive()) return
            if (e.shiftKey && rowAnchorRef.current !== null) {
                updateActiveSelection(fullRow(rowAnchorRef.current, r))
            } else if (e.ctrlKey || e.metaKey) {
                rowAnchorRef.current = r
                if (!toggleSelection(fullRow(r, r))) return
            } else {
                rowAnchorRef.current = r
                setActiveCell({ row: r, col: 0 })
                setSelection(fullRow(r, r))
            }
            isRowDraggingRef.current = true
            dragStartRef.current = { x: e.clientX, y: e.clientY }
        },
        [
            editingCell,
            commitEdit,
            rowDrag,
            fullRow,
            setSelection,
            updateActiveSelection,
            toggleSelection,
        ],
    )

    // --- 列ヘッダ（列全体の選択） ---
    const handleColHeaderMouseDown = useCallback(
        (c: number, e: React.MouseEvent) => {
            if (editingHeader !== null) return
            if (editingCell && !commitEdit()) {
                e.preventDefault()
                colDrag.cancel()
                return
            }
            // 行が 1 つも無いときは、選べるセルが無い。
            if (e.button !== 0 || total === 0) return
            setCtxMenu(null)
            // 選択済みの列をつかんだ。動かさずに離したときに、その列だけの選択にする。
            if (colDrag.isActive() && grabbedColsRef.current.kept) return
            if (e.shiftKey && colAnchorRef.current !== null) {
                updateActiveSelection(fullCol(colAnchorRef.current, c))
            } else if (e.ctrlKey || e.metaKey) {
                colAnchorRef.current = c
                if (!toggleSelection(fullCol(c, c))) return
            } else {
                colAnchorRef.current = c
                setActiveCell({ row: 0, col: c })
                setSelection(fullCol(c, c))
            }
            // 列名をつかんだときは並べ替えのドラッグになるので、範囲選択は始めない。
            const onLabel = (e.target as HTMLElement).closest(".vox-header-label") !== null
            const movable = onColumnsMove ? !hasModifier(e) : !!onColumnReorder
            isColDraggingRef.current = !(movable && onLabel)
            dragStartRef.current = { x: e.clientX, y: e.clientY }
        },
        [
            editingHeader,
            editingCell,
            onColumnReorder,
            onColumnsMove,
            colDrag,
            commitEdit,
            total,
            fullCol,
            setSelection,
            updateActiveSelection,
            toggleSelection,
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
        if (total === 0 || columns.length === 0) return
        setActiveCell({ row: 0, col: 0 })
        setSelection({
            start: { row: 0, col: 0 },
            end: { row: total - 1, col: columns.length - 1 },
            kind: "all",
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
            editingHeaderRef.current = c
            setEditingHeader(c)
            setHeaderEditValue(columns[c]?.name ?? "")
        },
        [onColumnRename, columns, setSelection],
    )
    const closeHeaderEdit = useCallback(() => {
        editingHeaderRef.current = null
        setEditingHeader(null)
    }, [])
    const commitHeaderEdit = useCallback(() => {
        const col = editingHeaderRef.current
        if (col === null) return
        // 先に閉じる。Enter のあとフォーカスを移すと blur でもう一度呼ばれるため。
        closeHeaderEdit()
        const name = headerEditValue.trim()
        const oldName = columns[col]?.name
        if (name && name !== oldName) {
            const renamed = columns.map((c, i) => (i === col ? { ...c, name } : c))
            // ホストが並べ替え・絞り込みの列名も合わせて変える場合と、変えない場合がある。
            const follow = <T extends { column: string }>(specs: T[]): T[] =>
                specs.map((s) => (s.column === oldName ? { ...s, column: name } : s))
            renameKeysRef.current = [
                invalidationKeyOf(renamed, sort, filters, search, queryKey),
                invalidationKeyOf(renamed, follow(sort), follow(filters), search, queryKey),
            ]
            onColumnRename?.(col, name)
        }
    }, [closeHeaderEdit, headerEditValue, columns, sort, filters, search, queryKey, onColumnRename])
    useEffect(() => {
        if (editingHeader !== null && headerInputRef.current) {
            // 見出しだけが横に動いて、本体とずれないようにする。
            headerInputRef.current.focus({ preventScroll: true })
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
    // 見出しのクリックと同じく、この列だけの並べ替えに置き換え、Shift なら他の列を残す。
    const applySortMode = useCallback(
        (c: number, mode: string, additive: boolean) => {
            const name = columns[c]?.name
            if (!name || !onSortChange) {
                setSortMenu(null)
                return
            }
            const current = sort.find((s) => s.column === name)
            const spec: SortSpec = { column: name, direction: current?.direction ?? "asc", mode }
            if (!additive) onSortChange([spec])
            else {
                onSortChange(
                    current ? sort.map((s) => (s.column === name ? spec : s)) : [...sort, spec],
                )
            }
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
    /** 待っている間に行の並びが変わり、操作を取りやめたことを知らせる。 */
    const notifyChanged = useCallback(() => {
        platform.notify("info", labels.changedWhileWaiting)
    }, [platform, labels])
    /** コピーできなかったことを、画面とホストの両方へ伝える。 */
    const reportCopyError = useCallback(
        (err: unknown) => {
            platform.notify("error", labels.copyFailed)
            onError?.(err, { phase: "clipboard" })
        },
        [platform, labels, onError],
    )
    /** 範囲のうち、まだ取得していない行を [開始, 終了) の並びで返す。 */
    const findMissingRows = useCallback(
        (rects: Rect[]): [number, number][] => {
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
            return missing
        },
        [rows, total],
    )
    /**
     * 未取得の行（findMissingRows の結果）を取りに行く。待つ間に行の並びが変わったときや、
     * サーバが途中までしか返さなかったときは、残りを空とみなさずに知らせて null を返す。
     */
    const fetchMissingRows = useCallback(
        async (missing: [number, number][]): Promise<Map<number, VisibleRow> | null> => {
            const keyBefore = resultKeyRef.current
            const fetched = new Map<number, VisibleRow>()
            for (const [s, e] of missing) {
                const part = await fetchRange(s, e)
                let complete = part !== null && resultKeyRef.current === keyBefore
                for (let r = s; complete && r < e; r++) complete = part?.has(r) ?? false
                if (!part || !complete) {
                    notifyChanged()
                    return null
                }
                for (const [r, row] of part) fetched.set(r, row)
            }
            return fetched
        },
        [fetchRange, notifyChanged, resultKeyRef],
    )
    /**
     * 値を写す操作（オートフィル・Ctrl+D / R）の元になる行を用意してから run を呼ぶ。すべて
     * 取得済みならその場で、無ければ取りに行ってから呼ぶ（空の値で上書きしないため）。
     */
    const withSourceRows = useCallback(
        (sources: Rect[], run: (read: (r: number, c: number) => CellValue) => void) => {
            const reader =
                (fetched: Map<number, VisibleRow>) =>
                (r: number, c: number): CellValue => {
                    const edited = editBuffer.getEditedValue(r, c)
                    if (edited !== undefined) return edited
                    return (rows.get(r) ?? fetched.get(r))?.values[c] ?? null
                }
            const missing = findMissingRows(sources)
            if (missing.length === 0) {
                run(reader(new Map()))
                return
            }
            if (missing.reduce((n, [s, e]) => n + e - s, 0) > HEAVY_CELL_LIMIT) {
                platform.notify("error", labels.selectionTooLarge)
                return
            }
            void (async () => {
                let fetched: Map<number, VisibleRow> | null
                try {
                    fetched = await fetchMissingRows(missing)
                } catch (err) {
                    platform.notify("error", labels.error)
                    onError?.(err, { phase: "fetch" })
                    return
                }
                if (fetched) run(reader(fetched))
            })()
        },
        [editBuffer, rows, findMissingRows, fetchMissingRows, platform, labels, onError],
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
            withSourceRows([src], (read) => {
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
                            sourceRows.map((r) => read(r, c)),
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
                            sourceCols.map((c) => read(r, c)),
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
            })
        },
        [
            activeRange,
            fillPlan,
            total,
            columns,
            withSourceRows,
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
        const cancelFill = (e: KeyboardEvent) => {
            if (e.key !== "Escape" || !fillDragging) return
            setFillDragging(false)
            setFillTarget(null)
        }
        window.addEventListener("mouseup", up)
        window.addEventListener("keydown", cancelFill)
        return () => {
            window.removeEventListener("mouseup", up)
            window.removeEventListener("keydown", cancelFill)
        }
    }, [fillDragging, fillTarget, applyFill])

    const handleFillHandleMouseDown = useCallback((e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()
        dragStartRef.current = { x: e.clientX, y: e.clientY }
        setFillDragging(true)
    }, [])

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
            const missing = findMissingRows(rects)
            let fetched: Map<number, VisibleRow> | null = null
            if (missing.length > 0) {
                const toastId = platform.notify("loading", labels.preparingCopy)
                try {
                    fetched = await fetchMissingRows(missing)
                    if (!fetched) return null
                } catch (err) {
                    // コピーと CSV 書き出しの両方から呼ばれるので、取得の失敗として伝える。
                    platform.notify("error", labels.error)
                    onError?.(err, { phase: "fetch" })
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
        [
            platform,
            labels,
            rows,
            findMissingRows,
            fetchMissingRows,
            editBuffer,
            onError,
            focusProxy,
        ],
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
            return buildTsv(rects, (r, c) =>
                cellToClipboardText(getRawValue(r, c), columns[c]?.type),
            )
        },
        [rows, total, columns, getRawValue],
    )

    /** コピーできたら true。失敗・キャンセル時は false（カットはこの結果を見てから消す）。 */
    const handleCopy = useCallback(async (): Promise<boolean> => {
        if (selRects.length === 0) return false
        try {
            const getValue = await resolveSelectionValues(selRects)
            if (!getValue) return false
            await platform.writeText(
                buildTsv(selRects, (r, c) => cellToClipboardText(getValue(r, c), columns[c]?.type)),
            )
            return true
        } catch (err) {
            reportCopyError(err)
            return false
        }
    }, [selRects, columns, resolveSelectionValues, platform, reportCopyError])

    /**
     * 選択範囲を CSV としてエクスポートする（platform.saveFile）。列全体を選んでいるときは、
     * 表として読めるように先頭へ列名の行を付ける。
     */
    const handleExportCsv = useCallback(async () => {
        if (selRects.length === 0) return
        try {
            const getValue = await resolveSelectionValues(selRects)
            if (!getValue) return
            const wholeColumns = selections.every((sel) => isWholeColumns(sel, total))
            const csv = buildCsv(
                selRects,
                (r, c) => cellToClipboardText(getValue(r, c), columns[c]?.type),
                wholeColumns ? (c) => columns[c]?.name ?? "" : undefined,
            )
            await platform.saveFile({
                suggestedName: "selection.csv",
                mimeType: "text/csv",
                // BOM が無いと、Excel で直接開いたときに日本語などが文字化けする。
                data: `\uFEFF${csv}`,
            })
        } catch (err) {
            platform.notify("error", labels.exportFailed)
            onError?.(err, { phase: "clipboard" })
        }
    }, [selRects, selections, total, columns, resolveSelectionValues, platform, labels, onError])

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
                    const oldValue = getRawValue(r, c)
                    const newValue = parseInputValue("", columns[c]?.type)
                    // もう空のセルは変えない（null を空文字に書き換えない）。未取得の行は
                    // 元の値が分からないので必ず書く。
                    const known = rows.has(r) || editBuffer.isDirty(r, c)
                    if (known && (oldValue === null || oldValue === newValue)) continue
                    edits.push({ row: r, col: c, oldValue, newValue })
                }
            }
        }
        applyEdits(edits)
    }, [
        readOnly,
        selRects,
        total,
        columns,
        rows,
        editBuffer,
        columnEditable,
        getRawValue,
        applyEdits,
        platform,
        labels,
    ])

    /** 切り取りをホストに任せる（onCut）。コピーも消去もしない。 */
    const requestCut = useCallback(() => {
        const sel = selections[0]
        if (readOnly || !sel) return
        if (selections.length > 1) platform.notify("error", labels.cutMultipleRanges)
        else onCut?.(normalizeSelection(sel))
    }, [readOnly, selections, platform, labels, onCut])

    /**
     * コピーで 1 つの表につなげられない範囲は、切り取らない（コピーは最後の範囲だけになるので、
     * 残りの値が失われてしまう）。
     */
    const refuseCut = useCallback((): boolean => {
        if (canJoinRects(selRects)) return false
        platform.notify("error", labels.cutMultipleRanges)
        return true
    }, [selRects, platform, labels])

    const handleCut = useCallback(async () => {
        if (readOnly) return
        if (selRects.length === 0) return
        if (onCut) return requestCut()
        if (refuseCut()) return
        if (totalCellCount(selRects) > HEAVY_CELL_LIMIT) {
            platform.notify("error", labels.selectionTooLarge)
            return
        }
        // コピーに失敗（権限拒否・キャンセル等）したら消さない。消したうえにクリップボードにも
        // 残っていない、というデータ消失を防ぐ。
        const keyBefore = resultKeyRef.current
        const copied = await handleCopy()
        if (!copied) return
        // 待つ間に行の並びが変わっていたら、同じ位置は別のレコードなので消さない。
        if (resultKeyRef.current !== keyBefore) return notifyChanged()
        clearSelectedCells()
    }, [
        readOnly,
        selRects,
        onCut,
        requestCut,
        refuseCut,
        platform,
        labels,
        resultKeyRef,
        handleCopy,
        notifyChanged,
        clearSelectedCells,
    ])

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
            // 行が 1 つも無い表では選べるセルが無いので、先頭から貼る（行はホストに足してもらう）。
            const anchor = selMin
                ? { row: selMin.r1, col: selMin.c1 }
                : (activeCell ?? (loaded && total === 0 ? { row: 0, col: 0 } : null))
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
            // 件数がまだ分からないうちは、足りないかどうか判断できないので頼まない。
            if (neededRows > available && onAppendRow && loaded) {
                const orderBefore = orderKeyRef.current
                try {
                    await onAppendRow(available, neededRows - available)
                } catch (err) {
                    platform.notify("error", labels.pasteFailed)
                    onError?.(err, { phase: "commit" })
                    return
                }
                available = await waitForTotal(neededRows)
                // 待つ間に並べ替えなどが変わっていたら、同じ位置は別のレコードなので貼らない。
                if (orderKeyRef.current !== orderBefore) return notifyChanged()
            }
            // 待った後は行が取り直されていることがあるので、最新の状態を使う。
            const { getRawValue, applyEdits } = editToolsRef.current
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
                            const oldValue = getRawValue(row, col)
                            const newValue = parseInputValue(
                                line[ci] ?? "",
                                column?.type,
                                column?.options,
                                oldValue,
                            )
                            edits.push({ row, col, oldValue, newValue })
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
            loaded,
            editToolsRef,
            orderKeyRef,
            notifyChanged,
            onError,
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
            platform.notify("error", labels.pasteFailed)
            onError?.(err, { phase: "clipboard" })
        }
    }, [readOnly, platform, labels, applyPasteText, onError])

    // --- 上・左のセルの値で埋める（Ctrl+D / Ctrl+R） ---
    /**
     * 選択範囲の先頭の行（列）の値で、残りを埋める。1 行（列）だけの選択なら 1 つ上（左）の
     * 値を入れる。元になる行が未取得なら取りに行く（空の値で上書きしないため）。
     */
    const fillFromEdge = useCallback(
        (direction: "down" | "right") => {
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
            withSourceRows(
                jobs.map((job) => job.source),
                (read) => {
                    const edits: CellEdit[] = []
                    const seen = new Set<string>()
                    for (const { source, target } of jobs) {
                        for (let r = target.r1; r <= target.r2; r++) {
                            for (let c = target.c1; c <= target.c2; c++) {
                                if (seen.has(`${r}:${c}`) || !columnEditable(c, r)) continue
                                seen.add(`${r}:${c}`)
                                edits.push({
                                    row: r,
                                    col: c,
                                    oldValue: getRawValue(r, c),
                                    newValue: read(down ? source.r1 : r, down ? c : source.c1),
                                })
                            }
                        }
                    }
                    applyEdits(edits)
                },
            )
        },
        [
            readOnly,
            selRects,
            platform,
            labels,
            total,
            columns.length,
            withSourceRows,
            columnEditable,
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
                const current = getBodyTop()
                if (row < bodyOffset) {
                    // 固定行はいつも見えているので、縦には動かさない。
                } else if (top < current) setBodyTop(top)
                else if (top + rowHeight > current + el.clientHeight)
                    setBodyTop(top + rowHeight - el.clientHeight)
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
            getBodyTop,
            setBodyTop,
        ],
    )
    /** 編集欄への入力。画面の外へスクロールしていたら、編集中のセルへ戻す。 */
    const handleEditInput = (value: string) => {
        setEditValue(value)
        if (editingCell) scrollIntoView(editingCell.row, editingCell.col)
    }
    const scrollIntoViewRef = useLatest(scrollIntoView)
    useEffect(() => {
        const input = editInputRef.current
        if (!editingCell || !input) return
        // ブラウザに任せると、固定列の下に隠れたままになったり、高さを縮めた表でずれたりする。
        input.focus({ preventScroll: true })
        scrollIntoViewRef.current(editingCell.row, editingCell.col)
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
    }, [editingCell, scrollIntoViewRef])

    // --- 検索ヒットへの移動 ---
    // ヒットが変わったとき（と、行数が分かって移動できるようになったとき）だけ動かす。
    const shownHitRef = useRef<CellAddress | null>(null)
    useEffect(() => {
        const el = bodyRef.current
        if (!el || !currentSearchHit || shownHitRef.current === currentSearchHit) return
        const { row, col } = currentSearchHit
        if (row >= total) return
        shownHitRef.current = currentSearchHit
        const top = (row - bodyOffset) * rowHeight
        const current = getBodyTop()
        if (row >= bodyOffset && (top < current || top > current + el.clientHeight - rowHeight)) {
            setBodyTop(top - el.clientHeight / 3)
        }
        scrollIntoView(null, col)
    }, [currentSearchHit, total, bodyOffset, rowHeight, getBodyTop, setBodyTop, scrollIntoView])

    /** Undo / Redo を行い、変わったセルが見えるように選択とスクロールを移す。 */
    const stepHistory = useCallback(
        (step: () => CellAddress[]) => {
            const cells = step()
            const first = cells[0]
            if (!first) return
            const rect = cells.reduce(
                (r, c) => ({
                    r1: Math.min(r.r1, c.row),
                    r2: Math.max(r.r2, c.row),
                    c1: Math.min(r.c1, c.col),
                    c2: Math.max(r.c2, c.col),
                }),
                { r1: first.row, r2: first.row, c1: first.col, c2: first.col },
            )
            // 変わったセルが長方形に並んでいなければ、最初のセルだけを選ぶ。
            const filled = totalCellCount([rect]) === cells.length
            const start = filled ? { row: rect.r1, col: rect.c1 } : first
            setActiveCell(start)
            setSelection({ start, end: filled ? { row: rect.r2, col: rect.c2 } : start })
            scrollIntoView(start.row, start.col)
        },
        [setSelection, scrollIntoView],
    )
    const undo = useCallback(() => stepHistory(editBuffer.undo), [stepHistory, editBuffer])
    const redo = useCallback(() => stepHistory(editBuffer.redo), [stepHistory, editBuffer])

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
    const moveActiveRef = useLatest(moveActive)
    const startTypingRef = useLatest(startTyping)
    /** 最終行の Enter。行の追加をホストに頼み、増えたら新しい行へ移る。 */
    const appendRowAndMove = useCallback(
        async (col: number) => {
            if (readOnly || !onAppendRow || !loaded || appendingRef.current) return
            const from = { row: total - 1, col, typed: "" }
            const orderBefore = orderKeyRef.current
            appendingRef.current = from
            let added = false
            try {
                await onAppendRow(total, 1)
                added = (await waitForTotal(total + 1)) > total
            } catch (err) {
                onError?.(err, { phase: "commit" })
            } finally {
                appendingRef.current = null
            }
            // 待つ間に別のセルへ移ったり、編集を始めたり、並びが変わったりしていたら、選択を
            // 動かさない。行が 1 つも無かったときは、いまのセルも無い。
            const active = activeCellRef.current
            const moved = active ? active.row !== from.row || active.col !== col : total > 0
            if (moved || editingCellRef.current || orderKeyRef.current !== orderBefore) return
            if (added) moveActiveRef.current(total, col)
            // 待つ間に打たれた文字で編集を始める。行が増えなければ、元のセルに入れる。
            if (from.typed) startTypingRef.current(added ? total : from.row, col, from.typed)
        },
        [
            readOnly,
            onAppendRow,
            loaded,
            total,
            onError,
            waitForTotal,
            activeCellRef,
            orderKeyRef,
            moveActiveRef,
            startTypingRef,
        ],
    )
    /** Enter で下（Shift なら上）へ。最終行なら行の追加を頼む。押しっぱなしでは頼まない。 */
    const moveByEnter = useCallback(
        ({ row, col }: Cell, up: boolean, repeat: boolean) => {
            moveActive(row + (up ? -1 : 1), col)
            if (!up && !repeat && row >= total - 1) void appendRowAndMove(col)
        },
        [moveActive, total, appendRowAndMove],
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
            const kind =
                row === head.row && col === head.col
                    ? activeRange?.kind
                    : kindAfterExtend(activeRange?.kind, dr !== 0)
            updateActiveSelection({
                start: activeRange?.start ?? cell,
                end: { row, col },
                ...(kind ? { kind } : {}),
            })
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
            if (isImeKey(e)) return
            // 見出しなどのボタンにフォーカスがあるときの決定キーと Tab は、ボタンのもの。
            if (e.target instanceof HTMLButtonElement) {
                if (e.key === "Enter" || e.key === " " || e.key === "Tab") return
                // ほかのキーは表の操作。フォーカスも移して、続く Enter がボタンを押さないようにする。
                if (!NON_GRID_KEYS.includes(e.key)) focusProxy()
            }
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
                // CapsLock 中は "A" で届く。
                if (!e.shiftKey && (e.key === "a" || e.key === "A")) {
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
                        void platform.writeText(tsv).catch(reportCopyError)
                    } else {
                        void handleCopy()
                    }
                    return
                }
                if (!readOnly && (e.key === "x" || e.key === "X")) {
                    e.preventDefault()
                    if (onCut) return requestCut()
                    if (refuseCut()) return
                    const tsv = buildTsvFromCache(selRects)
                    if (tsv !== null) {
                        // 書き込めたときだけ消す（失敗時に消してしまうとデータが消失する）。
                        const keyBefore = resultKeyRef.current
                        void platform.writeText(tsv).then(() => {
                            if (resultKeyRef.current !== keyBefore) notifyChanged()
                            else clearSelectedCells()
                        }, reportCopyError)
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
                    if (e.shiftKey) redo()
                    else undo()
                    return
                }
                if (!readOnly && (e.key === "y" || e.key === "Y")) {
                    e.preventDefault()
                    redo()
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
                        moveByEnter(editingCell, e.shiftKey, e.repeat)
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

            if (e.key === "Escape" && cutRange && onCutCancel) {
                // ドラッグ中の Esc は、ドラッグの取り消しに使う。
                if (colDrag.isActive() || rowDrag.isActive() || rangeDrag.isActive()) return
                if (fillDragging) return
                e.preventDefault()
                onCutCancel()
                return
            }

            // 文字キーは IME プロキシ（不可視 textarea）へ入力されるため、扱わない場合でも
            // 既定動作を止める。止めないと打った文字が textarea に溜まり、次の IME 入力の
            // 確定文字列に混ざる。
            const isTypingKey = isPrintableKey(e)
            if (!activeCell) {
                if (isTypingKey) e.preventDefault()
                const startKeys = ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"]
                if (e.key === "Enter" && total === 0) {
                    e.preventDefault()
                    void appendRowAndMove(0)
                } else if (total > 0 && startKeys.includes(e.key)) {
                    // キーボードだけで使い始められるように、見えている先頭のセルを選ぶ。
                    e.preventDefault()
                    moveActive(bodyOffset + Math.ceil(getBodyTop() / rowHeight), 0)
                }
                return
            }
            // Ctrl+Space / Shift+Space: 選択中の列全体 / 行全体へ広げる。
            if (e.key === " " && !e.altKey && !e.metaKey && e.ctrlKey !== e.shiftKey) {
                e.preventDefault()
                if (total === 0) return
                const { start, end, kind }: Selection = activeRange ?? {
                    start: activeCell,
                    end: activeCell,
                }
                const next = e.ctrlKey ? fullCol(start.col, end.col) : fullRow(start.row, end.row)
                if (e.ctrlKey) colAnchorRef.current = start.col
                else rowAnchorRef.current = start.row
                // 行全体を選んでいて列全体へ（またはその逆へ）広げたら、全選択になる。
                const all = kind === "all" || kind === (e.ctrlKey ? "rows" : "columns")
                updateActiveSelection(all ? { ...next, kind: "all" } : next)
                return
            }
            if (!readOnly && mod && !e.altKey && !e.shiftKey) {
                const key = e.key.toLowerCase()
                if (key === "d" || key === "r") {
                    e.preventDefault()
                    fillFromEdge(key === "d" ? "down" : "right")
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
                // 行の端では止めずに、ブラウザの Tab で表の外へ出られるようにする。
                const atEnd = c === (e.shiftKey ? 0 : columns.length - 1)
                if (stepInSelection(activeCell, "row", e.shiftKey)) e.preventDefault()
                else if (!atEnd) {
                    e.preventDefault()
                    moveActive(r, c + (e.shiftKey ? -1 : 1))
                }
            } else if (e.key === "Enter") {
                e.preventDefault()
                if (stepInSelection(activeCell, "column", e.shiftKey)) return
                moveByEnter(activeCell, e.shiftKey, e.repeat)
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
                e.preventDefault()
                startTyping(r, c, e.key)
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
            clearSelectedCells,
            onCut,
            requestCut,
            refuseCut,
            cutRange,
            onCutCancel,
            fillDragging,
            colDrag,
            rowDrag,
            rangeDrag,
            reportCopyError,
            resultKeyRef,
            notifyChanged,
            undo,
            redo,
            appendRowAndMove,
            bodyOffset,
            getBodyTop,
            commitEdit,
            commitEditValue,
            editValue,
            cancelEdit,
            focusProxy,
            moveActive,
            moveByEnter,
            moveByArrow,
            stepInSelection,
            fillFromEdge,
            activeRange,
            updateActiveSelection,
            fullCol,
            fullRow,
            total,
            viewportHeight,
            rowHeight,
            startEdit,
            startTyping,
            columnEditable,
            applyEdits,
        ],
    )

    // --- コンテキストメニュー ---
    // 右クリック位置のセルが選択範囲外なら、そのセルを選択してからメニューを開く（Excel 同様。
    // 選択外セルへの「貼り付け」が旧アクティブセルに落ちる事故を防ぐ）。readOnly でも
    // コピー/エクスポートは使えるためメニュー自体は開く。
    const openCellMenu = useCallback(
        (r: number, c: number, x: number, y: number) => {
            if (!cellInRects(selRects, r, c)) {
                setActiveCell({ row: r, col: c })
                setSelection({ start: { row: r, col: c }, end: { row: r, col: c } })
            }
            setCtxMenu({ x, y, target: "cell", row: r, col: c })
        },
        [selRects, setSelection],
    )
    const handleCellContextMenu = useCallback(
        (r: number, c: number, e: React.MouseEvent) => {
            // 編集欄の中では、文字の切り取りや貼り付けができるブラウザのメニューを出す。
            if (editingCell?.row === r && editingCell.col === c) return
            e.preventDefault()
            if (editingCell && !commitEdit()) return
            openCellMenu(r, c, e.clientX, e.clientY)
        },
        [editingCell, commitEdit, openCellMenu],
    )
    /** メニューキーと Shift+F10。フォーカスのあるプロキシに届くので、いまのセルの下に開く。 */
    const handleProxyContextMenu = (e: React.MouseEvent) => {
        e.preventDefault()
        if (!activeCell) return
        scrollIntoView(activeCell.row, activeCell.col)
        const { left, bottom } = e.currentTarget.getBoundingClientRect()
        openCellMenu(activeCell.row, activeCell.col, left, bottom)
    }
    const handleRowHeaderContextMenu = useCallback(
        (r: number, e: React.MouseEvent) => {
            e.preventDefault()
            if (editingCell && !commitEdit()) return
            const inSelection = selections.some((sel) => {
                const { r1, r2 } = normalizeRect(sel)
                return isWholeRows(sel, columns.length) && r >= r1 && r <= r2
            })
            if (!inSelection) {
                rowAnchorRef.current = r
                setActiveCell({ row: r, col: 0 })
                setSelection(fullRow(r, r))
            }
            setCtxMenu({ x: e.clientX, y: e.clientY, target: "rowHeader", row: r, col: null })
        },
        [editingCell, commitEdit, selections, columns.length, setSelection, fullRow],
    )
    // 左上の角のメニューは、ホストが項目を決めるとき（contextMenuItems）だけ出す。
    const handleCornerContextMenu = (e: React.MouseEvent) => {
        if (!contextMenuItems) return
        e.preventDefault()
        if (editingCell && !commitEdit()) return
        handleSelectAll()
        setColMenu(null)
        setCtxMenu({ x: e.clientX, y: e.clientY, target: "corner", row: null, col: null })
    }
    // 列見出しの右クリック。選択中の列の上なら選択を保ち、そうでなければその列を選ぶ。
    // 出せる項目が無いとき（対応するコールバックが 1 つも無い）はブラウザのメニューのままにする。
    const canEditColumns = !readOnly && !!(onInsertColumn || onDeleteColumns)
    const hasColMenu =
        canEditColumns ||
        !!(onHideColumns || onSortChange || onFilterButtonClick || contextMenuItems)
    const handleColHeaderContextMenu = useCallback(
        (c: number, e: React.MouseEvent) => {
            if (editingHeader !== null || !hasColMenu) return
            e.preventDefault()
            if (editingCell && !commitEdit()) return
            const full = normalizeRects(selections.filter((sel) => isWholeColumns(sel, total)))
            let cols = [c]
            if (cellInRects(full, 0, c)) {
                cols = columns.map((_, i) => i).filter((i) => cellInRects(full, 0, i))
            } else if (total > 0) {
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
            selections,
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
                setBodyTop((row - bodyOffset) * rowHeight)
            },
            scrollToCell: (row, col) => {
                setBodyTop((row - bodyOffset) * rowHeight)
                // 固定列はいつも見えている。それ以外は固定列のすぐ右に出す。
                const frozenN = Math.max(0, Math.min(frozenColumns, columns.length))
                if (bodyRef.current && col >= frozenN) {
                    bodyRef.current.scrollLeft = colLeft(col) - colLeft(frozenN)
                }
            },
            focusCell: (row, col) => {
                markPicked()
                setActiveCell({ row, col })
                setSelection({ start: { row, col }, end: { row, col } })
                focusProxy()
            },
            getSelection: () => selections,
            setSelection: (sel) => {
                markPicked()
                setSelections(sel)
                // いまのセルが選択の外に取り残されないようにする。
                const last = sel[sel.length - 1]
                setActiveCell((cell) => {
                    if (!last) return null
                    const inside = cell && cellInRects([normalizeRect(last)], cell.row, cell.col)
                    return inside ? cell : { ...last.start }
                })
            },
            getActiveCell: () => (activeCell ? { ...activeCell } : null),
            getCellValue: (row, col) => {
                if (row < 0 || row >= total || col < 0 || col >= columns.length) return undefined
                const edited = editBuffer.getEditedValue(row, col)
                if (edited !== undefined) return edited
                const entry = rows.get(row)
                return entry ? (entry.values[col] ?? null) : undefined
            },
            getRowId: (row) => rows.get(row)?.id,
            startEdit: (row, col) => startEdit(row, col),
            startHeaderEdit: (col) => {
                if (!onColumnRename || !columns[col] || editingHeader === col) return
                if (editingCell && !commitEdit()) return
                commitHeaderEdit()
                scrollIntoView(null, col)
                startHeaderEdit(col)
            },
            isEditing: () =>
                editingCellRef.current !== null || editingHeader !== null || proxyComposing,
            commitEdit: () => {
                if (proxyComposing) return false
                commitHeaderEdit()
                return editingCellRef.current === null || commitEdit()
            },
            getLocalEdits: () => editBuffer.getLocalEdits(),
            clearLocalEdits: (saved) => editBuffer.clear(saved),
            undo: () => void editBuffer.undo(),
            redo: () => void editBuffer.redo(),
            invalidate: () => invalidate(),
        }),
        [
            bodyOffset,
            rowHeight,
            setBodyTop,
            colLeft,
            frozenColumns,
            selections,
            activeCell,
            rows,
            total,
            columns,
            setSelection,
            startEdit,
            editBuffer,
            invalidate,
            focusProxy,
            markPicked,
            onColumnRename,
            editingCell,
            editingHeader,
            proxyComposing,
            commitEdit,
            commitHeaderEdit,
            startHeaderEdit,
            scrollIntoView,
        ],
    )

    // --- レンダリング ---
    const headerWidth = rowHeaderWidth + columns.reduce((sum, _, i) => sum + getColWidth(i), 0)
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
    /** 本体の要素の中での行の上端(px)。縮めているときは、要素の外へはみ出さないように止める。 */
    const bodyRowTop = (r: number): number => {
        const top = (r - bodyOffset) * rowHeight - scrollShift
        return scrollScale === 1
            ? top
            : Math.max(-rowHeight, Math.min(spacerHeight - rowHeight, top))
    }
    /** 選択枠の上端と高さ。縮めているときは、描いている行の範囲に切り詰める。 */
    const bodyOutline = (rect: Rect): { top: number; height: number } => {
        let r1 = Math.max(rect.r1, bodyOffset)
        let r2 = rect.r2
        if (scrollScale !== 1) {
            r1 = Math.max(r1, visibleStart)
            r2 = Math.min(r2, visibleEnd - 1)
        }
        return {
            top: (r1 - bodyOffset) * rowHeight - scrollShift,
            height: Math.max(0, r2 - r1 + 1) * rowHeight,
        }
    }
    /** 本体に枠を描く範囲か。縮めているときは、見えていない範囲を除く。 */
    const showsInBody = (rect: Rect): boolean =>
        rect.r2 >= bodyOffset &&
        (scrollScale === 1 || (rect.r2 >= visibleStart && rect.r1 < visibleEnd))

    /**
     * 範囲を、本体／固定行バンド × 固定列／それ以外 の 4 か所のうち 1 か所に収まる分だけ切り出し、
     * 枠を置く位置を返す。そこに見える部分が無ければ null。
     */
    const outlineIn = (
        rect: Rect,
        area: "body" | "band",
        frozen: boolean,
    ): {
        rect: Rect
        style: { left: number; top: number; width: number; height: number }
    } | null => {
        const c1 = frozen ? rect.c1 : Math.max(rect.c1, frozenCols)
        const c2 = frozen ? Math.min(rect.c2, frozenCols - 1) : rect.c2
        if (c1 > c2) return null
        const x = { left: colLeft(c1), width: colLeft(c2) + getColWidth(c2) - colLeft(c1) }
        if (area === "body") {
            // 固定行だけの範囲は本体に描かない。跨ぐ場合は本体側の行に切り詰める。
            if (!showsInBody(rect)) return null
            const r1 = Math.max(rect.r1, scrollScale === 1 ? bodyOffset : visibleStart)
            const r2 = scrollScale === 1 ? rect.r2 : Math.min(rect.r2, visibleEnd - 1)
            return { rect: { r1, r2, c1, c2 }, style: { ...x, ...bodyOutline(rect) } }
        }
        if (rect.r1 >= frozenCount) return null
        const r2 = Math.min(rect.r2, frozenCount - 1)
        return {
            rect: { r1: rect.r1, r2, c1, c2 },
            style: { ...x, top: rect.r1 * rowHeight, height: (r2 - rect.r1 + 1) * rowHeight },
        }
    }
    // 切り取り中の範囲。行や列が減っても、表の外へは描かない。
    const cutRect = ((): Rect | null => {
        if (!cutRange) return null
        const rect = normalizeRect(cutRange)
        const r2 = Math.min(rect.r2, total - 1)
        const c2 = Math.min(rect.c2, columns.length - 1)
        return rect.r1 > r2 || rect.c1 > c2 ? null : { ...rect, r2, c2 }
    })()
    // 選択枠をつかめるのは、選択が 1 つで、編集もフィルもしていないとき。
    const grabbableRect =
        onRangeMove && selRects.length === 1 && !editingCell && !fillDragging ? selRects[0]! : null
    /** 4 か所のうち 1 か所に描く枠（選択・切り取り・移動先）と、選択枠をつかむための縁。 */
    const renderOutlines = (area: "body" | "band", frozen: boolean): ReactElement => {
        const outline = (rect: Rect | null, className: string, key?: number) => {
            const piece = rect && outlineIn(rect, area, frozen)
            return piece && <div key={key} className={className} style={piece.style} />
        }
        const grab = grabbableRect && outlineIn(grabbableRect, area, frozen)
        return (
            <>
                {selRects.map((rect, i) => outline(rect, "vox-selection-outline", i))}
                {outline(cutRect, "vox-cut-outline")}
                {outline(moveTarget, "vox-move-outline")}
                {grab && grabbableRect && renderGrabEdges(grabbableRect, grab.rect, grab.style)}
            </>
        )
    }
    /** 選択枠の縁。固定列などで切り分けた境目には置かない。 */
    const renderGrabEdges = (
        whole: Rect,
        part: Rect,
        { left, top, width, height }: { left: number; top: number; width: number; height: number },
    ): ReactElement[] => {
        const right = left + width - GRAB_SIZE
        const bottom = top + height - GRAB_SIZE
        const edges: [boolean, CSSProperties][] = [
            [part.r1 === whole.r1, { left, top, width, height: GRAB_SIZE }],
            [part.c1 === whole.c1, { left, top, width: GRAB_SIZE, height }],
            [
                part.r2 === whole.r2,
                { left, top: bottom, width: width - GRAB_CORNER_GAP, height: GRAB_SIZE },
            ],
            [
                part.c2 === whole.c2,
                { left: right, top, width: GRAB_SIZE, height: height - GRAB_CORNER_GAP },
            ],
        ]
        return edges.flatMap(([shown, edgeStyle], i) =>
            shown
                ? [
                      <div
                          key={`grab-${i}`}
                          className="vox-grab-edge"
                          style={edgeStyle}
                          onPointerDown={handleRangePointerDown}
                          onMouseDown={(e) => {
                              // つかんだとき以外（Shift+クリックやタッチ）は、下のセルを押したのと同じ。
                              if (rangeDrag.isActive()) return setCtxMenu(null)
                              const { row, col } = cellAtPoint(e)
                              handleCellMouseDown(row, col, e)
                          }}
                          onDoubleClick={(e) => {
                              const { row, col } = cellAtPoint(e)
                              startEditByClick(row, col)
                          }}
                          onContextMenu={(e) => {
                              const { row, col } = cellAtPoint(e)
                              handleCellContextMenu(row, col, e)
                          }}
                      />,
                  ]
                : [],
        )
    }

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
                        title={labels.filterButton}
                        aria-label={`${labels.filterButton} ${name}`}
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
                        title={labels.sortButton}
                        aria-label={`${labels.sortButton} ${name}`}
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
                data-frozen={(show && activeCell.col < frozenCols) || undefined}
                onContextMenu={handleProxyContextMenu}
                // フォーカスはこの textarea にあるため、アクティブセルの読み上げ対象も
                // ここに持たせる（参照先はグリッド本体）。
                aria-controls={gridId}
                aria-activedescendant={activeCell ? activeCellId : undefined}
                style={
                    show && activeCell
                        ? {
                              left: colLeft(activeCell.col),
                              top: inBand ? activeCell.row * rowHeight : bodyRowTop(activeCell.row),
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
                        startTyping(activeCell.row, activeCell.col, text)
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
    const renderEditor = (col: (typeof columns)[number], hasLineBreak: boolean): ReactElement => {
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
                        // 却下されたら、選び直せるように編集欄を残す。
                        if (commitEditValue(e.target.value)) focusProxy()
                    }}
                    onBlur={handleEditorBlur}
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
        const wrapsText = col.wrap && (col.type === undefined || col.type === "string")
        if (wrapsText || (col.type !== "date" && hasLineBreak)) {
            // input は改行を保持できないため、折り返す列や改行を含む値では textarea を使う。
            return (
                <textarea
                    ref={(el) => {
                        editInputRef.current = el
                    }}
                    className="vox-cell-input vox-cell-textarea"
                    value={editValue}
                    onChange={(e) => handleEditInput(e.target.value)}
                    onBlur={handleEditorBlur}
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
                onChange={(e) => handleEditInput(e.target.value)}
                onBlur={handleEditorBlur}
                onCompositionStart={() => (composingRef.current = true)}
                onCompositionEnd={() => (composingRef.current = false)}
            />
        )
    }

    // 下のハンドラが ref を読むのは操作されたときだけだが、描画中に呼ぶ関数の中にあるため誤って
    // 警告される。
    /* eslint-disable react-hooks/refs */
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
                className={
                    "vox-row" +
                    (rowDrop?.at === rowIdx
                        ? rowDrop.after
                            ? " vox-row--drop-after"
                            : " vox-row--drop"
                        : "")
                }
                style={{ top, height: rowHeight }}
                role="row"
                aria-rowindex={rowIdx + 2}
            >
                <div
                    className={`vox-row-header${rowSelected ? " vox-row-header--selected" : ""}`}
                    role="rowheader"
                    aria-colindex={1}
                    style={{ width: rowHeaderWidth, height: rowHeight }}
                    onPointerDown={(e) => handleRowPointerDown(rowIdx, e)}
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
                    const text = isEditing ? "" : getCellText(rowIdx, c)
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
                            onDoubleClick={() => startEditByClick(rowIdx, c)}
                            onContextMenu={(e) => handleCellContextMenu(rowIdx, c, e)}
                        >
                            {isEditing &&
                                renderEditor(col, String(getRawValue(rowIdx, c)).includes("\n"))}
                            {text !== "" && <span className="vox-cell-text">{text}</span>}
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

    /* eslint-enable react-hooks/refs */

    const bodyRows: ReactElement[] = []
    for (let r = visibleStart; r < visibleEnd; r++) bodyRows.push(renderRow(r, bodyRowTop(r)))
    // 編集中の行は、画面の外へスクロールしても描き続ける。消すと編集欄からフォーカスが外れ、
    // 戻ってきてもキー入力が効かなくなる。
    const editingRow = editingCell?.row
    if (
        editingRow !== undefined &&
        editingRow >= bodyOffset &&
        editingRow < total &&
        (editingRow < visibleStart || editingRow >= visibleEnd)
    ) {
        bodyRows.push(renderRow(editingRow, bodyRowTop(editingRow)))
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

    // --- メニューの項目 ---
    const cellMenuGroups = (): MenuAction[][] => {
        const none = selRects.length === 0
        const copy: MenuAction = {
            key: "copy",
            label: labels.contextCopy,
            disabled: none,
            onSelect: () => void handleCopy(),
        }
        const exportCsv: MenuAction = {
            key: "exportCsv",
            label: labels.contextExportCsv,
            disabled: none,
            onSelect: () => void handleExportCsv(),
        }
        // readOnly でもコピーと書き出しはできる（編集系は出さない）。
        if (readOnly) return [[copy, exportCsv]]
        const insertRow = (pos: "above" | "below"): MenuAction => ({
            key: pos === "above" ? "insertRowAbove" : "insertRowBelow",
            label: pos === "above" ? labels.contextInsertRowAbove : labels.contextInsertRowBelow,
            disabled: !activeCell,
            onSelect: () => {
                // 複数の行を選んでいるときは、選択の途中ではなく、その上か下へ入れる。
                const rect =
                    selMin ?? (activeCell && normalizeRect({ start: activeCell, end: activeCell }))
                if (rect) onInsertRow?.(pos === "above" ? rect.r1 : rect.r2, pos)
            },
        })
        return [
            [
                {
                    key: "cut",
                    label: labels.contextCut,
                    disabled: none,
                    onSelect: () => void handleCut(),
                },
                copy,
                {
                    key: "paste",
                    label: labels.contextPaste,
                    disabled: !activeCell || !canReadClipboard,
                    onSelect: () => void handlePasteFromMenu(),
                },
                exportCsv,
            ],
            onInsertRow ? [insertRow("above"), insertRow("below")] : [],
            onDeleteRows
                ? [
                      {
                          key: "deleteRows",
                          label: labels.contextDeleteRows,
                          disabled: none,
                          onSelect: deleteSelectedRows,
                      },
                  ]
                : [],
            [
                {
                    key: "undo",
                    label: labels.contextUndo,
                    disabled: !editBuffer.canUndo(),
                    onSelect: undo,
                },
                {
                    key: "redo",
                    label: labels.contextRedo,
                    disabled: !editBuffer.canRedo(),
                    onSelect: redo,
                },
            ],
        ]
    }
    const columnMenuGroups = ({
        col,
        cols,
        anchor,
    }: NonNullable<typeof colMenu>): MenuAction[][] => {
        const item = (key: string, label: string, onSelect: () => void): MenuAction => ({
            key,
            label,
            onSelect,
        })
        const sorted = sort.some((s) => s.column === columns[col]?.name)
        return [
            onSortChange
                ? [
                      item("sortAsc", labels.contextSortAscending, () => sortByColumn(col, "asc")),
                      item("sortDesc", labels.contextSortDescending, () =>
                          sortByColumn(col, "desc"),
                      ),
                      {
                          ...item("sortClear", labels.sortClear, () => clearSortColumn(col)),
                          disabled: !sorted,
                      },
                  ]
                : [],
            onFilterButtonClick
                ? [item("filter", labels.contextFilter, () => onFilterButtonClick(col, anchor))]
                : [],
            canEditColumns && onInsertColumn
                ? [
                      item("insertColumnLeft", labels.contextInsertColumnLeft, () =>
                          onInsertColumn(col, "left"),
                      ),
                      item("insertColumnRight", labels.contextInsertColumnRight, () =>
                          onInsertColumn(col, "right"),
                      ),
                  ]
                : [],
            [
                ...(canEditColumns && onDeleteColumns
                    ? [
                          item("deleteColumns", labels.contextDeleteColumns, () =>
                              onDeleteColumns(cols),
                          ),
                      ]
                    : []),
                ...(onHideColumns
                    ? [item("hideColumns", labels.contextHideColumns, () => onHideColumns(cols))]
                    : []),
            ],
        ]
    }
    /** 内蔵の項目に、ホストの変更（contextMenuItems）を反映する。 */
    const menuItemsFor = (
        place: Omit<MenuContext, "selections">,
        groups: MenuAction[][],
    ): MenuItem[] => {
        const defaults = joinMenuGroups(groups)
        if (!contextMenuItems) return defaults
        return trimSeparators(contextMenuItems({ ...place, selections }, defaults))
    }

    // 一度も届いていないうちは「0 件」と決めつけず、読み込み中として扱う。
    const isEmpty = total === 0 && loaded && status !== "error"
    const isLoading = rows.size === 0 && !isEmpty && status !== "error"
    // 表示できる行が無いままエラーになったときはエラーオーバーレイ（再試行付き）を出す。
    const showError = status === "error" && rows.size === 0
    // 一部のチャンクだけ失敗した場合は、表示済みの行を隠さずに小さな再試行バーを出す
    //（黙って空行のまま放置すると「データが無い」と誤解される）。
    const showErrorBar = status === "error" && rows.size > 0

    return (
        <div
            ref={rootRef}
            id={gridId}
            className={
                "vox-sheet" +
                (moveTarget ? " vox-sheet--moving" : "") +
                (className ? ` ${className}` : "")
            }
            data-vox-theme={theme === "system" ? undefined : theme}
            role="grid"
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            aria-multiselectable
            aria-busy={isLoading}
            aria-rowcount={total + 1}
            aria-colcount={columns.length + 1}
            aria-readonly={readOnly}
            aria-activedescendant={activeCell ? activeCellId : undefined}
            // 中にフォーカスがある間は Tab の止まり先から外す。外さないと、Shift+Tab で戻った
            // ときに下の onFocus がまた中へ入れてしまい、表の前へ出られない。
            tabIndex={focusWithin ? -1 : 0}
            style={rootStyle}
            onKeyDown={handleKeyDown}
            onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setFocusWithin(false)
            }}
            onFocus={(e) => {
                setFocusWithin(true)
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
                    onContextMenu={handleCornerContextMenu}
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
                                    (colSelected ? " vox-header-cell--selected" : "") +
                                    (draggedCols &&
                                    c >= draggedCols.from &&
                                    c < draggedCols.from + draggedCols.count
                                        ? " vox-header-cell--dragging"
                                        : "") +
                                    (colDrop?.at === c
                                        ? colDrop.after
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
                                        onBlur={(e) => {
                                            // 別のウィンドウへ移っただけなら、そのまま残す。
                                            if (document.activeElement !== e.currentTarget) {
                                                commitHeaderEdit()
                                            }
                                        }}
                                        onMouseDown={(e) => e.stopPropagation()}
                                        onKeyDown={(e) => {
                                            if (isImeKey(e)) return
                                            if (e.key !== "Enter" && e.key !== "Escape") return
                                            e.preventDefault()
                                            if (e.key === "Enter") commitHeaderEdit()
                                            else closeHeaderEdit()
                                            focusProxy()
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
                            title={labels.addColumn}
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
                            {renderOutlines("band", false)}
                            {frozenCols > 0 && (
                                <div
                                    className="vox-frozen-outline-layer"
                                    role="presentation"
                                    ref={bandFrozenOutlineRef}
                                >
                                    {renderOutlines("band", true)}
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
                    style={{ height: spacerHeight, width: headerWidth }}
                >
                    {bodyRows}
                    {renderOutlines("body", false)}
                    {frozenCols > 0 && (
                        <div
                            className="vox-frozen-outline-layer"
                            role="presentation"
                            ref={bodyFrozenOutlineRef}
                        >
                            {renderOutlines("body", true)}
                        </div>
                    )}
                    {renderImeProxy("body")}
                </div>
            </div>

            {/* 取得中に表示できる行が無いとき（初回ロード・ソート/フィルタ再取得で行を破棄した直後）は
                ローディングを出す。total>0 でも rows が空なら「データ無し」に見えるため。
                スクロールでの追加取得（rows は残っている）ではオーバーレイは出さない。 */}
            {isLoading && (
                <div className="vox-overlay" role="status">
                    {renderLoading ? renderLoading() : labels.loading}
                </div>
            )}
            {isEmpty && (
                <div className="vox-overlay" role="status">
                    {renderEmpty ? renderEmpty() : labels.empty}
                </div>
            )}
            {showError && (
                <div className="vox-overlay vox-overlay--error" role="alert">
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
                    items={menuItemsFor(
                        { target: ctxMenu.target, row: ctxMenu.row, col: ctxMenu.col },
                        // eslint-disable-next-line react-hooks/refs -- ref を読むのは項目を選んだときだけ
                        cellMenuGroups(),
                    )}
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
                    items={menuItemsFor(
                        { target: "columnHeader", row: null, col: colMenu.col },
                        columnMenuGroups(colMenu),
                    )}
                />
            )}

            {sortMenu &&
                (() => {
                    const col = columns[sortMenu.col]
                    if (!col?.sortModes?.length) return null
                    const active = activeSortMode(sortMenu.col)
                    const sorted = sort.some((s) => s.column === col.name)
                    const items: CtxItem[] = col.sortModes.map((m) => ({
                        key: m.id,
                        label: (m.id === active ? "✓ " : "　") + m.label,
                        onSelect: (e) => applySortMode(sortMenu.col, m.id, e.shiftKey),
                    }))
                    if (sorted)
                        items.push("separator", {
                            key: "sortClear",
                            label: labels.sortClear,
                            onSelect: () => clearSortColumn(sortMenu.col),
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

/** メニューの部品が受け取る項目。並べ替え方法のメニューは Shift を見るため、イベントも渡す。 */
type CtxItem =
    "separator" | (Omit<MenuAction, "onSelect"> & { onSelect: (e: React.MouseEvent) => void })

/** 空のグループを除き、グループの間に区切り線を入れる。 */
const joinMenuGroups = (groups: MenuAction[][]): MenuItem[] =>
    groups
        .filter((group) => group.length > 0)
        .flatMap((group, i) => (i > 0 ? ["separator" as const, ...group] : group))

/** 先頭・末尾の区切り線と、続いた区切り線を除く。 */
const trimSeparators = (items: MenuItem[]): MenuItem[] => {
    const kept = items.filter((item, i) => item !== "separator" || items[i - 1] !== "separator")
    return kept.filter((item, i) => item !== "separator" || (i > 0 && i < kept.length - 1))
}

const ContextMenu = ({
    x,
    y,
    items,
    onClose,
}: {
    x: number
    y: number
    items: CtxItem[]
    onClose: () => void
}): ReactElement | null => {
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
        // 見出しのボタンや列幅の境目は伝播を止めるので、先に受け取る。
        document.addEventListener("mousedown", close, true)
        return () => document.removeEventListener("mousedown", close, true)
    }, [onClose])
    // 開いたら最初の有効項目へフォーカス（Enter で実行、矢印で移動、Esc で閉じる）。
    useEffect(() => {
        const first = ref.current?.querySelector<HTMLButtonElement>(
            ".vox-context-item:not(:disabled)",
        )
        first?.focus()
    }, [])
    // ホストが項目を 1 つも返さなかったら、開いていない状態へ戻す。
    const empty = items.length === 0
    useEffect(() => {
        if (empty) onClose()
    }, [empty, onClose])
    const handleKeyDown = (e: React.KeyboardEvent) => {
        // グリッド本体のキー操作へ流さない（裏でセルが動き、Enter での決定も止められてしまう）。
        e.stopPropagation()
        if (e.key === "Escape" || e.key === "Tab") {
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
    if (empty) return null
    return (
        <div
            ref={ref}
            className="vox-context-menu"
            style={{ left: pos.x, top: pos.y }}
            role="menu"
            onKeyDown={handleKeyDown}
        >
            {items.map((item, i) =>
                item === "separator" ? (
                    <div key={i} className="vox-context-separator" />
                ) : (
                    <button
                        key={i}
                        type="button"
                        className="vox-context-item"
                        role="menuitem"
                        disabled={item.disabled}
                        onClick={(e) => {
                            item.onSelect(e)
                            onClose()
                        }}
                    >
                        <span>{item.label}</span>
                        {item.shortcut && (
                            <span className="vox-context-shortcut">{item.shortcut}</span>
                        )}
                    </button>
                ),
            )}
        </div>
    )
}

export const VoxSheet = forwardRef<VoxSheetHandle, VoxSheetProps>(VoxSheetInner)
