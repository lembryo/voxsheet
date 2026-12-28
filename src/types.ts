import type {
    CSSProperties,
    KeyboardEvent as ReactKeyboardEvent,
    ReactElement,
    ReactNode,
} from "react"

/**
 * セル値。JSON シリアライズ可能な型に限定する。
 * - 日付は ISO 8601 文字列（推奨）または epoch ミリ秒で運び、列 type='date' で解釈する。
 *   いまの値が epoch ミリ秒のセルに日付を入れると、epoch ミリ秒で返す。
 * - null は SQL NULL を表現し、空文字 "" と区別する。
 */
export type CellValue = string | number | boolean | null

export type ColumnType = "string" | "number" | "date" | "boolean" | "select"
export type ColumnAlign = "left" | "right" | "center"

/**
 * type="select" 列の選択肢。value がセルに保存される実値、label は表示名（省略時は value を表示）。
 */
export type SelectOption = { value: CellValue; label?: string }

/** 列の表示整形。関数 > kind 別既定 の順で解決する。 */
export type ColumnFormat =
    | { kind: "number"; options: Intl.NumberFormatOptions }
    | { kind: "date"; options: Intl.DateTimeFormatOptions }
    | ((value: CellValue, ctx: { column: Column; row: number }) => string)

/** 列メタデータ。型は列が宣言し、描画・編集・比較・オートフィルを駆動する。 */
export type Column = {
    /** 識別子兼表示名（sort/filter の column 参照に使用） */
    name: string
    /** 既定 "string" */
    type?: ColumnType
    /** 既定は type から導出（number/date=right, boolean=center） */
    align?: ColumnAlign
    /** 既定は defaultColumnWidth。ユーザリサイズは列名キーで記憶する */
    width?: number
    format?: ColumnFormat
    /** 既定は親 readOnly に従う */
    editable?: boolean | ((ctx: { row: number }) => boolean)
    /** false / 文字列で却下 */
    validate?: (value: CellValue, ctx: { row: number }) => boolean | string
    /**
     * 並べ替え方式の選択肢（例: テキスト / 数値）。指定するとヘッダに方式ピッカー（▾）が出る。
     * 選択中の方式 id は SortSpec.mode に載り、実際の比較はホスト（バックエンド）が解釈する。
     * 未指定なら従来どおり direction トグルのみ（mode を載せない）。
     */
    sortModes?: SortMode[]
    /** 初期／既定の並べ替え方式 id（未指定なら sortModes[0]）。 */
    defaultSortMode?: string
    /**
     * type="select" のときの選択肢。編集時はドロップダウンになり、表示は一致する option の
     * label（無ければ実値）になる。type="select" 以外では無視される。
     */
    options?: SelectOption[]
    /**
     * 長い値や改行を含む値を、セルの中で折り返して表示する。行の高さは変わらないので、
     * 複数行を見せたいときは rowHeight を大きくする。文字列の列では編集欄が複数行になり、
     * Alt+Enter で改行できる。
     */
    wrap?: boolean
}

export type SortDirection = "asc" | "desc"
/** 並べ替え方式（例: テキスト / 数値）。id の意味づけと比較はホストが行う。 */
export type SortMode = { id: string; label: string }
/** 配列順 = 多列ソートの優先順位。mode は Column.sortModes 使用時の選択方式 id。 */
export type SortSpec = { column: string; direction: SortDirection; mode?: string }

export type FilterOperator =
    | "="
    | "!="
    | ">"
    | ">="
    | "<"
    | "<="
    | "contains"
    | "startsWith"
    | "endsWith"
    | "isNull"
    | "notNull"
export type FilterSpec = { column: string; operator: FilterOperator; value?: CellValue }

/** fetchRows に渡すクエリ。offset/limit はグリッド所有、sort/filters/search は controlled。 */
export type Query = {
    offset: number
    limit: number
    sort: SortSpec[]
    filters: FilterSpec[]
    search?: string
}

/** 行 ID。データベースの連番や UUID など。 */
export type RowId = string | number

/**
 * チャンク取得の戻り値。
 * data[i][j] = i 行目 j 列目、ids[i] が行 ID、ordinals[i] が表示順序。
 * ordinals[i] を明示的に null にすると、その行の行番号（左端 gutter）を空欄で描画する
 * （例: 固定ヘッダ行）。undefined（未指定）は従来どおり offset+i+1 にフォールバックする。
 * total はフィルタ適用後の総件数（毎回返すのが望ましい）。
 */
export type FetchResult = {
    data: CellValue[][]
    ids: RowId[]
    ordinals: (number | null)[]
    total?: number
}

/** 行データを範囲指定で取得する関数。signal で陳腐化した取得を中断できる。 */
export type FetchRowsFn = (query: Query, signal: AbortSignal) => Promise<FetchResult>

export type CellAddress = { row: number; col: number }
/**
 * 選び方。rows / columns は行番号・列見出しなどで行全体・列全体を選んだもの、all は全選択。
 * 1 列だけの表のように、範囲の大きさだけでは見分けられない場合があるため持たせている。
 */
export type SelectionKind = "cells" | "rows" | "columns" | "all"
/** 矩形選択。配列で複数レンジ（Excel 風）。kind が無ければセルの範囲。 */
export type Selection = { start: CellAddress; end: CellAddress; kind?: SelectionKind }
export type SelectionStats = {
    count: number
    numericCount: number
    sum: number | null
    average: number | null
    /**
     * 選択範囲に未取得（キャッシュ外）のセルが含まれ、集計が読み込み済みセルのみで
     * 計算されたことを示す。上限超過で集計を打ち切った場合も true。
     */
    partial?: boolean
}

export type CellEdit = { row: number; col: number; oldValue: CellValue; newValue: CellValue }
/** 1 操作（ペースト/オートフィル/カット）= Undo の単位。 */
export type EditAction = { edits: CellEdit[] }

/** onCellKeyDown に渡す文脈。 */
export type CellContext = { row: number; col: number; value: CellValue; column: Column }

// --- 右クリックメニュー ---

/** 右クリックした場所と、そのときの選択。 */
export type MenuContext = {
    target: "cell" | "rowHeader" | "columnHeader" | "corner"
    /** 右クリックした行。列見出しと左上の角では null。 */
    row: number | null
    /** 右クリックした列。行番号と左上の角では null。 */
    col: number | null
    selections: Selection[]
}
/**
 * メニューの項目。内蔵の項目の key は次のとおりで、変わらない。
 * - セル・行番号: cut / copy / paste / exportCsv / insertRowAbove / insertRowBelow / deleteRows /
 *   undo / redo
 * - 列見出し: sortAsc / sortDesc / sortClear / filter / insertColumnLeft / insertColumnRight /
 *   deleteColumns / hideColumns
 */
export type MenuAction = {
    key: string
    label: string
    /** 右端に薄く出すキーの表記（例 "Ctrl+X"）。表示だけで、キー操作は付かない。 */
    shortcut?: string
    disabled?: boolean
    onSelect: () => void
}
export type MenuItem = "separator" | MenuAction

// --- アイコン ---

export type IconName =
    "sortAscending" | "sortDescending" | "sortUnsorted" | "filter" | "filterActive"
export type IconProps = { size?: number; className?: string }
export type IconRenderer = (props: IconProps) => ReactElement
export type Icons = Partial<Record<IconName, IconRenderer>>

// --- 国際化（内蔵 UI 文言） ---

export type VoxLabels = {
    loading: string
    empty: string
    error: string
    retry: string
    contextCut: string
    contextCopy: string
    contextPaste: string
    contextInsertRowAbove: string
    contextInsertRowBelow: string
    contextDeleteRows: string
    contextExportCsv: string
    /** 列見出しの右クリックメニュー */
    contextInsertColumnLeft: string
    contextInsertColumnRight: string
    contextDeleteColumns: string
    contextHideColumns: string
    contextSortAscending: string
    contextSortDescending: string
    contextFilter: string
    /** 列見出しのボタン（ツールチップと読み上げ。読み上げでは後ろに列名が付く） */
    filterButton: string
    sortButton: string
    addColumn: string
    contextUndo: string
    contextRedo: string
    sortOptions: string
    sortClear: string
    confirmLargeCopyTitle: string
    confirmLargeCopyMessage: string
    confirmOk: string
    confirmCancel: string
    preparingCopy: string
    selectionTooLarge: string
    /** 貼り付けが表の外にはみ出して一部が貼れなかったときの通知文言。 */
    pasteClipped: string
    /** 1 つにまとめられない複数の範囲を切り取ろうとしたとき（onCut があれば複数の範囲すべて） */
    cutMultipleRanges: string
    /** validate が false を返したとき・日付が途中までしか入っていないとき */
    invalidValue: string
    /** クリップボードに書けなかったとき */
    copyFailed: string
    /** メニューから貼り付けられなかったとき・貼り付けるための行の追加に失敗したとき */
    pasteFailed: string
    /** CSV を保存できなかったとき */
    exportFailed: string
    /** 待っている間に並べ替えや絞り込みが変わり、操作を取りやめたとき */
    changedWhileWaiting: string
}

// --- プラットフォームアダプタ ---

export type ToastKind = "loading" | "success" | "error" | "info"
export type ConfirmOptions = {
    title?: string
    message: string
    confirmLabel?: string
    cancelLabel?: string
}
export type PlatformAdapter = {
    clipboard?: {
        readText?: () => Promise<string>
        writeText?: (text: string) => Promise<void>
    }
    notify?: (
        kind: ToastKind,
        message: string,
        opts?: { id?: string; durationMs?: number },
    ) => string
    confirm?: (opts: ConfirmOptions) => Promise<boolean>
    saveFile?: (opts: {
        suggestedName: string
        mimeType?: string
        data: string | Blob
    }) => Promise<void>
}

/** 命令的ハンドル（ref 経由）。 */
export type VoxSheetHandle = {
    scrollToRow: (row: number) => void
    scrollToCell: (row: number, col: number) => void
    focusCell: (row: number, col: number) => void
    getSelection: () => Selection[]
    /**
     * 選択を置き換える。いまのセルが新しい範囲の外なら、最後の範囲の起点へ移る。
     * columns の変更と同時に呼んだときは、変更後の列の位置として扱う。
     */
    setSelection: (sel: Selection[]) => void
    /** いまのセル（入力やキー操作の対象）。無ければ null。 */
    getActiveCell: () => CellAddress | null
    /**
     * セルの値（整形前。未保存の編集を反映）。まだ取得していない行や表の外は undefined、
     * 値が空のセルは null。
     */
    getCellValue: (row: number, col: number) => CellValue | undefined
    /** fetchRows が ids で返した行 ID。まだ取得していない行や表の外は undefined。 */
    getRowId: (row: number) => RowId | undefined
    startEdit: (row: number, col: number) => void
    /** 列名の編集を始める。onColumnRename が無ければ何もしない。 */
    startHeaderEdit: (col: number) => void
    /** セルか列名を編集しているか、日本語入力の変換中なら true。 */
    isEditing: () => boolean
    /**
     * 編集中の値を確定する。validate に却下されたときと、セルの上での変換中は false。
     * 編集していなければ true。
     */
    commitEdit: () => boolean
    /** 未コミット編集の取り出し */
    getLocalEdits: () => CellEdit[]
    /**
     * コミット後にローカル編集と Undo/Redo をクリアする。保存した編集（getLocalEdits の戻り値）を
     * 渡すと、保存を待つ間に入力された分は未コミットのまま残す。
     */
    clearLocalEdits: (saved?: CellEdit[]) => void
    undo: () => void
    redo: () => void
    /** キャッシュ破棄＋再取得（queryKey を使わない明示リフレッシュ） */
    invalidate: () => void
}

export type VoxSheetProps = {
    // --- データ（層3） ---
    /** 列定義（controlled）。表示/非表示は配列から除外で表現する。 */
    columns: Column[]
    /** 総行数。FetchResult.total で同期する。 */
    totalRows: number
    /** 行取得 (query, signal) => Promise<FetchResult> */
    fetchRows: FetchRowsFn
    /** ホスト独自クエリ入力の無効化キー */
    queryKey?: unknown

    // --- レイアウト・表示 ---
    /** 行の高さ(px)。既定 28。density より優先。 */
    rowHeight?: number
    /** フォントと行高をセットで切替。既定 "normal"。 */
    density?: "compact" | "normal" | "comfortable"
    /**
     * 表示倍率（controlled）。0.5〜2.0、既定 1。行の高さ・文字・列幅をまとめて拡大縮小する。
     * onColumnResize や Column.width の値は倍率 1 のときの幅のまま。
     */
    zoom?: number
    /** 列名の上に A, B, C… を表示するか。既定 false。 */
    showColumnLetters?: boolean
    /** 列幅既定(px)。既定 120。 */
    defaultColumnWidth?: number
    /**
     * 行番号列（左端 gutter）の幅(px)。明示指定するとその値を全箇所
     * （corner / 各行の行番号セル / 列 X オフセット起点 / 横スクロール総幅 / frozen sticky /
     * CSS 変数 --vox-row-header-width）に反映する。未指定なら autoRowHeaderWidth に従う。
     */
    rowHeaderWidth?: number
    /**
     * 行番号列の幅を totalRows の桁数から自動フィットするか。既定 true。
     * false にすると従来互換の固定幅（52px）に戻す。rowHeaderWidth 指定時は無視する。
     */
    autoRowHeaderWidth?: boolean
    /** 先頭から固定する行数。既定 0。縦スクロールしても上部に留まる。 */
    frozenRows?: number
    /** 先頭から固定する列数。既定 0。横スクロールしても左に留まる。 */
    frozenColumns?: number
    /** data-vox-theme を設定。既定 "system"。 */
    theme?: "light" | "dark" | "system"
    className?: string
    style?: CSSProperties
    /** 読み上げソフトに伝える表の名前。 */
    "aria-label"?: string
    /** 表の名前になる要素の id。aria-label より優先される。 */
    "aria-labelledby"?: string

    // --- 振る舞い（controlled ドメイン状態） ---
    /** 編集 UI 無効（コピー・選択・ナビは可）。 */
    readOnly?: boolean
    /** 多列ソート（controlled）。 */
    sort?: SortSpec[]
    /** フィルタ（controlled・条件 UI はホスト所有）。 */
    filters?: FilterSpec[]
    /** 検索キーワード。 */
    search?: string
    /** ハイライト対象セル。 */
    searchHighlights?: CellAddress[]
    /** 現在ヒット。変化でスクロールする。 */
    currentSearchHit?: CellAddress | null
    /** 切り取り中の範囲（controlled）。点線の枠で囲む。onCut と組み合わせて使う。 */
    cutRange?: Selection | null

    // --- 状態 UI・拡張 ---
    renderLoading?: () => ReactNode
    renderEmpty?: () => ReactNode
    labels?: Partial<VoxLabels>
    icons?: Icons
    platform?: PlatformAdapter
    /**
     * 右クリックメニューの項目を変える。defaults は内蔵の項目で、返した配列をそのまま表示する。
     * 空の配列なら何も出さない。メニューを開いている間は、描画のたびに呼ばれる。
     */
    contextMenuItems?: (ctx: MenuContext, defaults: MenuItem[]) => MenuItem[]

    // --- イベント（層3） ---
    /** none→asc→desc をグリッドがトグルし通知。未指定でソートボタン非表示。 */
    onSortChange?: (sort: SortSpec[]) => void
    /** フィルタ操作要求（ホストがポップオーバー表示）。未指定でフィルタボタン非表示。 */
    onFilterButtonClick?: (col: number, anchor: DOMRect) => void
    /** 列幅変更（ドラッグ/ダブルクリック自動フィット）。 */
    onColumnResize?: (col: number, width: number) => void
    /** ヘッダ名編集。未指定でリネーム無効。 */
    onColumnRename?: (col: number, newName: string) => void
    /** 列追加要求。未指定で追加ボタン非表示。 */
    onAddColumn?: (atCol: number) => void
    /** 列の挿入要求（列見出しの右クリックメニュー）。未指定・readOnly で項目非表示。 */
    onInsertColumn?: (atCol: number, pos: "left" | "right") => void
    /** 列の削除要求（列見出しの右クリックメニュー）。未指定・readOnly で項目非表示。 */
    onDeleteColumns?: (cols: number[]) => void
    /** 列を隠す要求（列見出しの右クリックメニュー）。未指定で項目非表示。 */
    onHideColumns?: (cols: number[]) => void
    /** Ctrl+ホイールでの拡大縮小の要求。未指定ならブラウザの拡大縮小に任せる。 */
    onZoomChange?: (zoom: number) => void
    /** 列のドラッグ並べ替え。未指定でヘッダのドラッグ無効（列順はホストが controlled で反映）。 */
    onColumnReorder?: (from: number, to: number) => void
    /**
     * 列見出しのドラッグでの移動。選択中の続いた列はまとめて動く。from から count 列を、
     * 移動前の数え方で gap 番目の列の手前へ（0 = 左端、columns.length = 右端）。
     * 渡すと onColumnReorder より優先。readOnly では無いものとして扱う。
     */
    onColumnsMove?: (from: number, count: number, gap: number) => void
    /** 選択中の行番号のドラッグでの移動。引数は onColumnsMove と同じ。readOnly では無効。 */
    onRowsMove?: (from: number, count: number, gap: number) => void
    /**
     * 選択枠のドラッグでの移動。from の左上が to に来る。copy は離したときに Ctrl（Mac は Cmd）を
     * 押していれば true。値を動かすのはホスト。readOnly では無効。
     */
    onRangeMove?: (from: Selection, to: CellAddress, copy: boolean) => void
    /**
     * 切り取りの要求（Ctrl+X / メニュー）。渡すと、グリッドはコピーも消去もしない。
     * ホストがコピーし、cutRange で印を付け、貼り付けたときに元を消す。
     */
    onCut?: (range: Selection) => void
    /** cutRange があるときの Esc。編集中とメニュー表示中は呼ばない。 */
    onCutCancel?: () => void
    /** ローカル編集の都度。 */
    onCellChange?: (edit: CellEdit) => void
    /** 未コミット変更の有無。 */
    onDirtyChange?: (hasChanges: boolean) => void
    /**
     * 行追加の要求。最下行での Enter（count=1）と、貼り付けが最終行を超えたとき
     * （count=不足行数）に呼ばれる。Promise を返すと、グリッドは行が増える（totalRows /
     * FetchResult.total が伸びる）のを待ってから貼り付けの続きを行う。
     * 未指定の場合、はみ出した分は貼らずに labels.pasteClipped で通知する。
     */
    onAppendRow?: (atRow: number, count?: number) => void | Promise<void>
    /** 行挿入要求。 */
    onInsertRow?: (atRow: number, pos: "above" | "below") => void
    /** 行削除要求。 */
    onDeleteRows?: (rows: number[]) => void
    /**
     * フィルハンドルのドラッグ／ダブルクリック。copy は Ctrl（Mac は Cmd）を押しながら
     * 操作したとき true（続きを作らずにくり返す）。
     */
    onAutoFill?: (p: {
        sourceRange: Selection
        direction: "down" | "up" | "left" | "right"
        toEnd: boolean
        copy?: boolean
    }) => void
    /** 選択変更。 */
    onSelectionChange?: (selection: Selection[]) => void
    /** いまのセルが変わったとき。無くなったら null。 */
    onActiveCellChange?: (cell: CellAddress | null) => void
    /** 選択集計（合計/平均/件数）。 */
    onSelectionStats?: (stats: SelectionStats | null) => void
    /** 既定キー処理前にフック（preventDefault で抑止）。 */
    onCellKeyDown?: (e: ReactKeyboardEvent, ctx: CellContext) => void
    /** 取得/行の追加（commit）/クリップボード操作の失敗。 */
    onError?: (err: unknown, ctx: { phase: "fetch" | "commit" | "clipboard" }) => void
}
