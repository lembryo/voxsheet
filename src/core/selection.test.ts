import { describe, expect, it } from "vitest"
import type { Selection, SelectionKind } from "../types"
import {
    followColumns,
    isWholeColumns,
    isWholeRows,
    kindAfterExtend,
    normalizeSelection,
} from "./selection"

const sel = (r1: number, c1: number, r2: number, c2: number, kind?: SelectionKind): Selection => ({
    start: { row: r1, col: c1 },
    end: { row: r2, col: c2 },
    ...(kind ? { kind } : {}),
})

describe("isWholeRows / isWholeColumns", () => {
    it("trusts kind over the size of the range", () => {
        expect(isWholeRows(sel(0, 0, 0, 0, "rows"), 1)).toBe(true)
        expect(isWholeRows(sel(0, 0, 0, 0, "cells"), 1)).toBe(false)
        expect(isWholeColumns(sel(0, 0, 0, 0, "columns"), 1)).toBe(true)
        expect(isWholeColumns(sel(0, 0, 4, 0, "rows"), 5)).toBe(false)
        expect(isWholeColumns(sel(0, 0, 4, 2, "all"), 5)).toBe(true)
    })

    it("falls back to the size, except where a single cell would look like a whole row", () => {
        expect(isWholeRows(sel(1, 2, 1, 0), 3)).toBe(true)
        expect(isWholeRows(sel(1, 0, 1, 1), 3)).toBe(false)
        expect(isWholeRows(sel(1, 0, 1, 0), 1)).toBe(false)
        expect(isWholeColumns(sel(0, 1, 0, 1), 1)).toBe(false)
    })
})

describe("kindAfterExtend", () => {
    it("keeps whole rows only vertically and whole columns only horizontally", () => {
        expect(kindAfterExtend("rows", true)).toBe("rows")
        expect(kindAfterExtend("rows", false)).toBeUndefined()
        expect(kindAfterExtend("columns", false)).toBe("columns")
        expect(kindAfterExtend("columns", true)).toBeUndefined()
        expect(kindAfterExtend("all", true)).toBe("rows")
        expect(kindAfterExtend("all", false)).toBe("columns")
        expect(kindAfterExtend(undefined, true)).toBeUndefined()
    })
})

it("normalizeSelection puts the start at the top left and keeps the kind", () => {
    expect(normalizeSelection(sel(3, 2, 1, 0, "rows"))).toEqual(sel(1, 0, 3, 2, "rows"))
})

describe("followColumns", () => {
    const before = ["a", "b", "c", "d"]

    it("keeps the kind while following the names", () => {
        const inserted = ["a", "x", "b", "c", "d"]
        expect(followColumns(sel(0, 1, 9, 1, "columns"), before, inserted)).toEqual([
            sel(0, 2, 9, 2, "columns"),
        ])
        expect(followColumns(sel(2, 0, 2, 3, "rows"), before, inserted)).toEqual([
            sel(2, 0, 2, 4, "rows"),
        ])
    })

    it("does not widen whole columns to a column inserted beside them", () => {
        expect(followColumns(sel(0, 0, 9, 0, "columns"), ["a"], ["x", "a"])).toEqual([
            sel(0, 1, 9, 1, "columns"),
        ])
    })

    it("follows several columns moved together, and drops them when scattered", () => {
        const range = sel(0, 1, 9, 2, "columns")
        expect(followColumns(range, before, ["a", "d", "b", "c"])).toEqual([
            sel(0, 2, 9, 3, "columns"),
        ])
        expect(followColumns(range, before, ["b", "a", "c", "d"])).toEqual([])
    })

    it("drops everything when no column is left", () => {
        expect(followColumns(sel(0, 0, 9, 3, "all"), before, [])).toEqual([])
    })
})
