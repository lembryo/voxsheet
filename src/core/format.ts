import type { CellValue, Column, ColumnAlign, ColumnType, SelectOption } from "../types"

/** 型から既定の水平アラインを導出する。 */
export const defaultAlign = (type: ColumnType | undefined): ColumnAlign => {
    if (type === "number") return "right"
    if (type === "date") return "right"
    if (type === "boolean") return "center"
    return "left"
}

/** epoch ミリ秒(number)または ISO 文字列を Date に変換する（失敗時 null）。 */
const toDate = (value: CellValue): Date | null => {
    if (value === null || value === "") return null
    const d = typeof value === "number" ? new Date(value) : new Date(String(value))
    return Number.isNaN(d.getTime()) ? null : d
}

// Intl フォーマッタは生成コストが高いので、options のシリアライズをキーにキャッシュする
//（セル描画のたびに new Intl.NumberFormat するとスクロール時の負荷が大きい）。
const FORMATTER_CACHE_LIMIT = 64
const numberFormatCache = new Map<string, Intl.NumberFormat>()
const dateFormatCache = new Map<string, Intl.DateTimeFormat>()

const cachedFormatter = <T>(cache: Map<string, T>, options: object, create: () => T): T => {
    const key = JSON.stringify(options)
    const hit = cache.get(key)
    if (hit) return hit
    const formatter = create()
    cache.set(key, formatter)
    if (cache.size > FORMATTER_CACHE_LIMIT) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
    }
    return formatter
}

/** select 列の value に一致する選択肢を探す（String 化して比較）。 */
export const findSelectOption = (
    options: SelectOption[] | undefined,
    value: CellValue,
): SelectOption | undefined => {
    if (!options) return undefined
    return options.find((o) => o.value === value || String(o.value) === String(value))
}

/**
 * date 列のエディタ（input[type="date"]）に渡す初期文字列。ISO 文字列は日付部分を、
 * epoch ミリ秒は YYYY-MM-DD へ正規化する（日付として解釈できない値は空文字）。
 */
export const toDateInputValue = (value: CellValue): string => {
    if (value === null) return ""
    if (typeof value === "string") return value.slice(0, 10)
    const d = toDate(value)
    return d ? d.toISOString().slice(0, 10) : ""
}

/**
 * セル値を表示文字列に整形する。column.format > 型別既定 の順で解決する。
 */
export const formatCellValue = (value: CellValue, column: Column, row: number): string => {
    const format = column.format
    if (typeof format === "function") return format(value, { column, row })
    if (value === null) return ""

    if (format && format.kind === "number" && typeof value === "number") {
        return cachedFormatter(
            numberFormatCache,
            format.options,
            () => new Intl.NumberFormat(undefined, format.options),
        ).format(value)
    }
    if (format && format.kind === "date") {
        const d = toDate(value)
        if (d) {
            return cachedFormatter(
                dateFormatCache,
                format.options,
                () => new Intl.DateTimeFormat(undefined, format.options),
            ).format(d)
        }
    }

    switch (column.type) {
        case "boolean":
            return value ? "✓" : ""
        case "date": {
            // 既定は YYYY-MM-DD（ISO のまま表示できる場合はそれを優先）
            if (typeof value === "string") return value
            const d = toDate(value)
            return d ? d.toISOString().slice(0, 10) : ""
        }
        case "select": {
            const option = findSelectOption(column.options, value)
            return option?.label ?? String(value)
        }
        default:
            return String(value)
    }
}

/**
 * 編集の生入力文字列を列の型に応じた CellValue へパースする。
 * パースできない場合は raw（文字列）を返し、検証はホスト/列 validate に委ねる。
 * select は options の実値（String 化一致）へ解決し、一致しなければ raw を返す。
 */
export const parseInputValue = (
    raw: string,
    type: ColumnType | undefined,
    options?: SelectOption[],
): CellValue => {
    if (raw === "") return type === "string" || type === undefined ? "" : null
    switch (type) {
        case "number": {
            const n = Number(raw.replace(/,/g, ""))
            return Number.isNaN(n) ? raw : n
        }
        case "boolean": {
            const lower = raw.trim().toLowerCase()
            if (["true", "1", "yes", "y", "✓"].includes(lower)) return true
            if (["false", "0", "no", "n"].includes(lower)) return false
            return raw
        }
        case "date":
            // 日付は ISO 文字列のまま保持する（解釈は表示側）。
            return raw
        case "select": {
            const option = findSelectOption(options, raw)
            return option ? option.value : raw
        }
        default:
            return raw
    }
}

/**
 * クリップボード（コピー/カット）用の生値文字列。整形（通貨等）を通すと同一グリッドへの
 * 再ペーストで型が崩れるため、コピーは常に raw 値をシリアライズする。
 */
export const cellToClipboardText = (value: CellValue): string => {
    if (value === null) return ""
    if (typeof value === "boolean") return value ? "true" : "false"
    return String(value)
}

/** 数値として解釈できる場合に number を返す（統計用）。 */
export const numericValue = (value: CellValue): number | null => {
    if (typeof value === "number") return value
    if (typeof value === "string" && value.trim() !== "") {
        const n = Number(value.replace(/,/g, ""))
        return Number.isNaN(n) ? null : n
    }
    return null
}
