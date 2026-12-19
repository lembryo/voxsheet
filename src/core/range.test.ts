import { describe, expect, it } from "vitest"
import {
    cellInRects,
    isFullColRect,
    isFullRowRect,
    normalizeRect,
    rowsInRects,
    totalCellCount,
} from "./range"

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

    it("detects whole-row and whole-column ranges", () => {
        expect(isFullRowRect({ r1: 3, r2: 4, c1: 0, c2: 9 }, 10)).toBe(true)
        expect(isFullRowRect({ r1: 3, r2: 4, c1: 1, c2: 9 }, 10)).toBe(false)
        expect(isFullColRect({ r1: 0, r2: 99, c1: 2, c2: 2 }, 100)).toBe(true)
        expect(isFullColRect({ r1: 1, r2: 99, c1: 2, c2: 2 }, 100)).toBe(false)
    })

    it("lists the union of rows in ascending order", () => {
        expect(
            rowsInRects([
                { r1: 4, r2: 5, c1: 0, c2: 0 },
                { r1: 1, r2: 4, c1: 1, c2: 1 },
            ]),
        ).toEqual([1, 2, 3, 4, 5])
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
