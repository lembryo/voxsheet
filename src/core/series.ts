import type { CellValue, ColumnType } from "../types"

const DAY_MS = 86_400_000
const PLAIN_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** 小数点以下の桁数（指数表記 1e-7 なども数える）。 */
const decimalsOf = (n: number): number => {
    const [mantissa = "", exponent = "0"] = String(n).split("e")
    const fraction = mantissa.split(".")[1]?.length ?? 0
    return Math.max(0, fraction - Number(exponent))
}

/** 数値の等差列なら続きを返す関数を、そうでなければ null を返す。 */
const numberSeries = (values: number[]): ((k: number) => number) | null => {
    const decimals = Math.max(...values.map(decimalsOf))
    // toFixed が扱えない桁数や、整数として正確に表せない大きさは対象にしない。
    if (decimals > 15 || values.some((v) => Math.abs(v) > Number.MAX_SAFE_INTEGER)) return null
    // 0.1 + 0.2 のような誤差を、元の値と同じ桁数に丸めて消す。
    const round = (n: number): number => Number(n.toFixed(decimals))
    const step = round(values[1]! - values[0]!)
    for (let i = 2; i < values.length; i++) {
        if (round(values[i]! - values[i - 1]!) !== step) return null
    }
    const last = values[values.length - 1]!
    // -0 を 0 に揃える（+ 0）。
    return (k) => round(last + step * k) + 0
}

type YearMonthDay = { y: number; m: number; d: number }

/** "YYYY-MM-DD" を分解する。存在しない日付（2026-02-30 など）は null。 */
const parseIsoDate = (value: CellValue): YearMonthDay | null => {
    const match = typeof value === "string" ? ISO_DATE.exec(value) : null
    if (!match) return null
    const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
    const date = new Date(0)
    date.setUTCFullYear(y, m - 1, d)
    return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? { y, m, d } : null
}

const utcMs = (y: number, monthIndex: number, d: number): number => {
    const date = new Date(0)
    date.setUTCFullYear(y, monthIndex, d)
    return date.getTime()
}

const toIsoDate = (ms: number): string | null => {
    const date = new Date(ms)
    if (Number.isNaN(date.getTime())) return null
    const y = date.getUTCFullYear()
    // 西暦 1〜9999 年の外は YYYY-MM-DD で表せない。
    return y >= 1 && y <= 9999 ? date.toISOString().slice(0, 10) : null
}

/** ISO 日付の等間隔（月単位または日単位）なら続きを返す関数を、そうでなければ null を返す。 */
const dateSeries = (dates: YearMonthDay[]): ((k: number) => string | null) | null => {
    const last = dates[dates.length - 1]!
    // 毎月同じ日が並んでいれば月単位で進める（2026-01-31, 2026-03-31 → 2026-05-31）。
    const months = dates.map((d) => d.y * 12 + d.m - 1)
    const monthStep = months[1]! - months[0]!
    const monthly =
        monthStep !== 0 &&
        dates.every((d) => d.d === last.d) &&
        months.every((m, i) => i === 0 || m - months[i - 1]! === monthStep)
    if (monthly) {
        return (k) => {
            const total = months[months.length - 1]! + monthStep * k
            const y = Math.floor(total / 12)
            const m = total - y * 12
            // その月に無い日（2 月 31 日など）は月末にする。
            const lastDay = new Date(utcMs(y, m + 1, 0)).getUTCDate()
            return toIsoDate(utcMs(y, m, Math.min(last.d, lastDay)))
        }
    }
    const days = dates.map((d) => utcMs(d.y, d.m - 1, d.d) / DAY_MS)
    const dayStep = days[1]! - days[0]!
    if (!days.every((d, i) => i === 0 || d - days[i - 1]! === dayStep)) return null
    return (k) => toIsoDate((days[days.length - 1]! + dayStep * k) * DAY_MS)
}

/** 続きを作れるなら k 番目（1 始まり）の値を返す関数を、作れなければ null を返す。 */
const continuationOf = (
    source: CellValue[],
    type: ColumnType | undefined,
): ((k: number) => CellValue) | null => {
    if (source.length < 2 || (type !== "number" && type !== "date")) return null
    if (source.every((v): v is number => typeof v === "number" && Number.isFinite(v))) {
        // date 列の数値は epoch ミリ秒。差をそのまま足していけばよい。
        return numberSeries(source)
    }
    if (type === "number") {
        // 数値を文字列のまま持つデータ（CSV など）。"007" や "1,234" は書式が崩れるので対象外。
        if (!source.every((v): v is string => typeof v === "string" && PLAIN_NUMBER.test(v))) {
            return null
        }
        const next = numberSeries(source.map(Number))
        if (!next) return null
        const decimals = Math.max(...source.map((v) => v.split(".")[1]?.length ?? 0))
        return (k) => next(k).toFixed(decimals)
    }
    const dates = source.map(parseIsoDate)
    if (!dates.every((d): d is YearMonthDay => d !== null)) return null
    return dateSeries(dates)
}

/**
 * オートフィルで埋める値を count 個作る。
 * - number / date 列で 2 つ以上の値が等間隔に並んでいれば、その続きを作る。
 * - それ以外（1 つだけ・間隔が不揃い・他の型・copy: true）は元の並びをくり返す。
 *
 * source は「埋める方向」の順に渡す。上や左へ埋めるときは逆順にして渡すこと
 * （返り値も元の範囲に近いほうから順に並ぶ）。
 */
export const fillSeries = (
    source: CellValue[],
    count: number,
    type?: ColumnType,
    options?: { copy?: boolean },
): CellValue[] => {
    if (source.length === 0) return []
    const repeat = (i: number): CellValue => source[i % source.length] ?? null
    const next = options?.copy ? null : continuationOf(source, type)
    // 表せない日付などに達したら null（空）にする。
    return Array.from({ length: Math.max(0, count) }, (_, i) => (next ? next(i + 1) : repeat(i)))
}
