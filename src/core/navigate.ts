import type { Rect } from "./range"

/**
 * Ctrl+矢印の移動先を求める（Excel と同じ規則）。
 * - いまのセルと隣に値があれば、値が続く最後のセルへ。
 * - どちらかが空なら、次に値があるセルへ。無ければ端へ。
 *
 * hasValue は値があれば true、空なら false、未取得で分からなければ undefined を返す。
 * 分からないセルに当たったら、そこから先は調べずに端まで動く。
 */
export const findDataEdge = (
    from: number,
    length: number,
    step: 1 | -1,
    hasValue: (index: number) => boolean | undefined,
): number => {
    const end = step > 0 ? Math.max(0, length - 1) : 0
    if ((end - from) * step <= 0) return end
    const current = hasValue(from)
    const next = hasValue(from + step)
    if (current === undefined || next === undefined) return end
    const inRun = current && next
    for (let i = from + step; i !== end; i += step) {
        const value = hasValue(inRun ? i + step : i)
        if (value === undefined) return end
        if (inRun ? !value : value) return i
    }
    return end
}

/** 範囲の中を Enter（縦優先）/ Tab（横優先）で順に回る。端まで来たら反対側へ戻る。 */
export const nextCellInRect = (
    rect: Rect,
    cell: { row: number; col: number },
    order: "column" | "row",
    step: 1 | -1,
): { row: number; col: number } => {
    const height = rect.r2 - rect.r1 + 1
    const width = rect.c2 - rect.c1 + 1
    const r = cell.row - rect.r1
    const c = cell.col - rect.c1
    const count = height * width
    const index = ((order === "column" ? c * height + r : r * width + c) + step + count) % count
    return order === "column"
        ? { row: rect.r1 + (index % height), col: rect.c1 + Math.floor(index / height) }
        : { row: rect.r1 + Math.floor(index / width), col: rect.c1 + (index % width) }
}

const isApple = (): boolean =>
    typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * 文字を打つキーか。修飾キーを使う文字も含める（欧州の配列の AltGr は Ctrl+Alt として届き、
 * Mac では Option で記号や文字を打つ）。
 */
export const isPrintableKey = (e: {
    key: string
    ctrlKey: boolean
    altKey: boolean
    metaKey: boolean
    getModifierState: (key: "AltGraph") => boolean
}): boolean => {
    if (e.key.length !== 1 || e.metaKey) return false
    if (e.getModifierState("AltGraph")) return true
    return !e.ctrlKey && (!e.altKey || isApple())
}

/** 列の位置（0 始まり）を Excel 式の英字にする（0 → A、25 → Z、26 → AA）。 */
export const columnLetters = (index: number): string => {
    let letters = ""
    for (let n = Math.floor(index) + 1; n > 0; n = Math.floor((n - 1) / 26)) {
        letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters
    }
    return letters
}

/** きょうの日付（利用者の時刻帯）を YYYY-MM-DD で返す。 */
export const todayIso = (now: Date = new Date()): string =>
    [
        String(now.getFullYear()).padStart(4, "0"),
        String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0"),
    ].join("-")
