import type { Selection, SelectionKind } from "../types"
import { normalizeRect } from "./range"

/**
 * 行全体の選択か。kind が無ければ範囲の大きさで判断する。1 列だけの表ではセルの選択と
 * 見分けられないので、行全体とはみなさない。
 */
export const isWholeRows = (sel: Selection, columnCount: number): boolean => {
    if (sel.kind) return sel.kind === "rows" || sel.kind === "all"
    const { c1, c2 } = normalizeRect(sel)
    return columnCount > 1 && c1 === 0 && c2 === columnCount - 1
}

/** 列全体の選択か。考え方は isWholeRows と同じ。 */
export const isWholeColumns = (sel: Selection, totalRows: number): boolean => {
    if (sel.kind) return sel.kind === "columns" || sel.kind === "all"
    const { r1, r2 } = normalizeRect(sel)
    return totalRows > 1 && r1 === 0 && r2 >= totalRows - 1
}

/** 始点が左上、終点が右下の選択にする。 */
export const normalizeSelection = (sel: Selection): Selection => {
    const { r1, r2, c1, c2 } = normalizeRect(sel)
    return { ...sel, start: { row: r1, col: c1 }, end: { row: r2, col: c2 } }
}

/** Shift+矢印で伸ばしたあとの kind。行全体を縦に、列全体を横に伸ばしたときだけ保つ。 */
export const kindAfterExtend = (
    kind: SelectionKind | undefined,
    vertical: boolean,
): SelectionKind | undefined => {
    const kept = vertical ? "rows" : "columns"
    return kind === kept || kind === "all" ? kept : undefined
}

/**
 * 列の増減・並べ替えに、選択を列名で追従させる。
 * - 行全体の選択は、新しい列の数に合わせて広げる（縮める）。
 * - 増減で間に列が入ったときは、続いた列ごとの範囲に分ける。
 * - 並べ替えで列がばらばらになったときは、外す。
 */
export const followColumns = (sel: Selection, prev: string[], names: string[]): Selection[] => {
    if (names.length === 0) return []
    const { c1, c2 } = normalizeRect(sel)
    const reordered = prev.length === names.length
    if (c1 === 0 && c2 === prev.length - 1 && sel.kind !== "columns") {
        if (reordered) return [sel]
        return [
            {
                ...sel,
                start: { row: sel.start.row, col: 0 },
                end: { row: sel.end.row, col: names.length - 1 },
            },
        ]
    }
    const newIndex = new Map(names.map((n, i) => [n, i]))
    const cols = prev
        .slice(c1, c2 + 1)
        .map((name) => newIndex.get(name))
        .filter((c) => c !== undefined)
        .sort((a, b) => a - b)
    const runs: { from: number; to: number }[] = []
    for (const c of cols) {
        const run = runs[runs.length - 1]
        if (run && c === run.to + 1) run.to = c
        else runs.push({ from: c, to: c })
    }
    if (reordered && runs.length !== 1) return []
    return runs.map(({ from, to }) => ({
        ...sel,
        start: { row: sel.start.row, col: from },
        end: { row: sel.end.row, col: to },
    }))
}
