import { describe, expect, it } from "vitest"
import { cellInRects, disjointRects, normalizeRect, totalCellCount } from "./range"

describe("range helpers", () => {
    it("normalizes a selection dragged in any direction", () => {
        expect(normalizeRect({ start: { row: 5, col: 3 }, end: { row: 1, col: 0 } })).toEqual({
            r1: 1,
            r2: 5,
            c1: 0,
            c2: 3,
        })
    })

    it("checks whether a cell is inside any range", () => {
        const rects = [
            { r1: 0, r2: 1, c1: 0, c2: 0 },
            { r1: 5, r2: 5, c1: 2, c2: 3 },
        ]
        expect(cellInRects(rects, 1, 0)).toBe(true)
        expect(cellInRects(rects, 5, 3)).toBe(true)
        expect(cellInRects(rects, 2, 0)).toBe(false)
    })

    it("splits overlapping ranges so that no cell is counted twice", () => {
        const rects = [
            { r1: 1, r2: 3, c1: 1, c2: 3 },
            { r1: 0, r2: 4, c1: 2, c2: 2 },
            { r1: 2, r2: 2, c1: 0, c2: 5 },
            { r1: 1, r2: 3, c1: 1, c2: 3 },
        ]
        const cells = new Set<string>()
        for (let r = 0; r < 8; r++) {
            for (let c = 0; c < 8; c++) if (cellInRects(rects, r, c)) cells.add(`${r}:${c}`)
        }
        const parts = disjointRects(rects)
        expect(totalCellCount(parts)).toBe(cells.size)
        for (const cell of cells) {
            const [r, c] = cell.split(":").map(Number)
            expect(parts.filter((part) => cellInRects([part], r!, c!)).length).toBe(1)
        }
    })

    it("counts cells, including overlapping and unloaded ones", () => {
        expect(
            totalCellCount([
                { r1: 0, r2: 9, c1: 0, c2: 1 },
                { r1: 0, r2: 0, c1: 0, c2: 0 },
            ]),
        ).toBe(21)
    })
})
