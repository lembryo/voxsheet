import { afterEach, describe, expect, it, vi } from "vitest"
import { columnLetters, findDataEdge, isPrintableKey, nextCellInRect, todayIso } from "./navigate"

describe("findDataEdge", () => {
    // x = 値あり、. = 空、? = 未取得
    const edge = (cells: string, from: number, step: 1 | -1) =>
        findDataEdge(from, cells.length, step, (i) =>
            cells[i] === "?" ? undefined : cells[i] === "x",
        )

    it("stops at the last filled cell of a run", () => {
        expect(edge("xxx..x", 0, 1)).toBe(2)
        expect(edge("x..xxx", 5, -1)).toBe(3)
    })

    it("jumps over blanks to the next filled cell", () => {
        expect(edge("xxx..x", 2, 1)).toBe(5)
        expect(edge("..x..", 0, 1)).toBe(2)
    })

    it("goes to the end when nothing stops it", () => {
        expect(edge("xxxx", 0, 1)).toBe(3)
        expect(edge("x...", 0, 1)).toBe(3)
        expect(edge("xxxx", 3, 1)).toBe(3)
        expect(edge("xxxx", 0, -1)).toBe(0)
        expect(findDataEdge(0, 0, 1, () => true)).toBe(0)
    })

    it("goes to the end once it reaches a cell that is not loaded", () => {
        expect(edge("xx??x.x", 0, 1)).toBe(6)
        expect(edge("?", 0, 1)).toBe(0)
    })
})

describe("nextCellInRect", () => {
    const rect = { r1: 1, r2: 2, c1: 3, c2: 4 }
    const walk = (order: "column" | "row", step: 1 | -1) => {
        const path: string[] = []
        let cell = { row: 1, col: 3 }
        for (let i = 0; i < 4; i++) {
            cell = nextCellInRect(rect, cell, order, step)
            path.push(`${cell.row}:${cell.col}`)
        }
        return path
    }

    it("goes down the columns, along the rows, and wraps around", () => {
        expect(walk("column", 1)).toEqual(["2:3", "1:4", "2:4", "1:3"])
        expect(walk("row", 1)).toEqual(["1:4", "2:3", "2:4", "1:3"])
        expect(walk("column", -1)).toEqual(["2:4", "1:4", "2:3", "1:3"])
    })
})

describe("columnLetters", () => {
    it("follows the spreadsheet naming", () => {
        expect([0, 25, 26, 51, 52, 701, 702].map(columnLetters)).toEqual([
            "A",
            "Z",
            "AA",
            "AZ",
            "BA",
            "ZZ",
            "AAA",
        ])
    })
})

describe("todayIso", () => {
    it("uses the local date", () => {
        expect(todayIso(new Date(2026, 0, 5, 0, 30))).toBe("2026-01-05")
        expect(todayIso(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31")
    })
})

describe("isPrintableKey", () => {
    const press = (key: string, held: string[] = []) => ({
        key,
        ctrlKey: held.includes("Control"),
        altKey: held.includes("Alt"),
        metaKey: held.includes("Meta"),
        getModifierState: (name: string) => held.includes(name),
    })
    afterEach(() => vi.restoreAllMocks())

    it("accepts plain keys and AltGr, but not shortcuts", () => {
        expect(isPrintableKey(press("a"))).toBe(true)
        expect(isPrintableKey(press("@", ["Control", "Alt", "AltGraph"]))).toBe(true)
        expect(isPrintableKey(press("a", ["Control"]))).toBe(false)
        expect(isPrintableKey(press("a", ["Meta"]))).toBe(false)
        expect(isPrintableKey(press("a", ["Alt"]))).toBe(false)
        expect(isPrintableKey(press("Enter"))).toBe(false)
    })

    it("accepts characters typed with Option on a Mac", () => {
        vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel")
        expect(isPrintableKey(press("å", ["Alt"]))).toBe(true)
        expect(isPrintableKey(press("å", ["Alt", "Control"]))).toBe(false)
    })
})
