import type { Selection } from "../types"

/** 正規化済みの矩形（r1<=r2, c1<=c2）。 */
export type Rect = { r1: number; r2: number; c1: number; c2: number }

export const normalizeRect = (sel: Selection): Rect => ({
    r1: Math.min(sel.start.row, sel.end.row),
    r2: Math.max(sel.start.row, sel.end.row),
    c1: Math.min(sel.start.col, sel.end.col),
    c2: Math.max(sel.start.col, sel.end.col),
})

export const normalizeRects = (selections: Selection[]): Rect[] => selections.map(normalizeRect)

export const rectContains = (rect: Rect, row: number, col: number): boolean =>
    row >= rect.r1 && row <= rect.r2 && col >= rect.c1 && col <= rect.c2

export const cellInRects = (rects: Rect[], row: number, col: number): boolean =>
    rects.some((rect) => rectContains(rect, row, col))

/** a から b と重なる部分を除いた残りを、重ならない矩形に分けて返す。 */
const subtractRect = (a: Rect, b: Rect): Rect[] => {
    const r1 = Math.max(a.r1, b.r1)
    const r2 = Math.min(a.r2, b.r2)
    const c1 = Math.max(a.c1, b.c1)
    const c2 = Math.min(a.c2, b.c2)
    if (r1 > r2 || c1 > c2) return [a]
    return [
        { ...a, r2: r1 - 1 },
        { ...a, r1: r2 + 1 },
        { r1, r2, c1: a.c1, c2: c1 - 1 },
        { r1, r2, c1: c2 + 1, c2: a.c2 },
    ].filter((rect) => rect.r1 <= rect.r2 && rect.c1 <= rect.c2)
}

/** 重なりの無い矩形に分ける（同じセルを二重に数えないため）。 */
export const disjointRects = (rects: Rect[]): Rect[] =>
    rects.reduce<Rect[]>(
        (done, rect) => [
            ...done,
            ...done.reduce((parts, d) => parts.flatMap((p) => subtractRect(p, d)), [rect]),
        ],
        [],
    )

/** レンジ群の総セル数（未取得行も含む論理的なセル数。重なりは二重に数える）。 */
export const totalCellCount = (rects: Rect[]): number =>
    rects.reduce((sum, rect) => sum + (rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1), 0)
