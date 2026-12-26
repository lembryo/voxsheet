import type { CellValue, Column, ColumnAlign, ColumnType, SelectOption } from "../types"

/** 型から既定の水平アラインを導出する。 */
export const defaultAlign = (type: ColumnType | undefined): ColumnAlign => {
    if (type === "number") return "right"
    if (type === "date") return "right"
    if (type === "boolean") return "center"
    return "left"
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/** 利用者の時刻帯での日付を YYYY-MM-DD にする。 */
const toLocalIsoDate = (d: Date): string =>
    [
        String(d.getFullYear()).padStart(4, "0"),
        String(d.getMonth() + 1).padStart(2, "0"),
        String(d.getDate()).padStart(2, "0"),
    ].join("-")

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
 * epoch ミリ秒は利用者の時刻帯の YYYY-MM-DD へ正規化する（日付として解釈できない値は空文字）。
 */
export const toDateInputValue = (value: CellValue): string => {
    if (value === null) return ""
    if (typeof value === "string") return value.slice(0, 10)
    const d = toDate(value)
    return d ? toLocalIsoDate(d) : ""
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
            // "2024-01-31" のような日付だけの値は UTC の 0 時と解釈される。利用者の時刻帯で
            // 整形すると前日になる地域があるため、UTC のまま整形する。
            const options =
                typeof value === "string" && DATE_ONLY.test(value)
                    ? { ...format.options, timeZone: "UTC" }
                    : format.options
            return cachedFormatter(
                dateFormatCache,
                options,
                () => new Intl.DateTimeFormat(undefined, options),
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
            return d ? toLocalIsoDate(d) : ""
        }
        case "select": {
            const option = findSelectOption(column.options, value)
            return option?.label ?? String(value)
        }
        default:
            return String(value)
    }
}

const GROUPED_NUMBER = /^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$/
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i

/**
 * 数値として読めれば number、読めなければ null を返す。全角の数字も読む。
 * カンマは桁区切りの位置にあるときだけ外す（"1,5" を 15 と読み違えないため）。
 */
const parseNumber = (text: string): number | null => {
    const s = text
        .normalize("NFKC")
        .trim()
        .replace(/^\u2212/, "-")
    const plain = GROUPED_NUMBER.test(s) ? s.replace(/,/g, "") : s
    if (!NUMBER.test(plain)) return null
    const n = Number(plain)
    return Number.isFinite(n) ? n : null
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
        case "number":
            return raw.trim() === "" ? null : (parseNumber(raw) ?? raw)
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
    return typeof value === "string" ? parseNumber(value) : null
}
