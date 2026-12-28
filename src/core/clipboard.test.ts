import { describe, expect, it } from "vitest"
import { buildCsv, buildTsv, canJoinRects, parseTsv } from "./clipboard"
import type { Rect } from "./range"

/** (r, c) → 行番号と列番号をつなげた文字列（例: 1 行 2 列 → "12"）を返すだけのセル値。 */
const coord = (r: number, c: number): string => `${r}${c}`

describe("parseTsv", () => {
    it("splits rows and cells", () => {
        expect(parseTsv("a\tb\nc\td")).toEqual([
            ["a", "b"],
            ["c", "d"],
        ])
    })

    it("treats CRLF as a single line break and ignores a trailing newline", () => {
        expect(parseTsv("a\r\nb\r\n")).toEqual([["a"], ["b"]])
    })

    it("keeps tabs, newlines and doubled quotes inside quoted cells", () => {
        expect(parseTsv('"x\ty"\t"line1\nline2"\t"say ""hi"""')).toEqual([
            ["x\ty", "line1\nline2", 'say "hi"'],
        ])
    })

    it("keeps empty cells", () => {
        expect(parseTsv("a\t\tc")).toEqual([["a", "", "c"]])
    })

    it("returns no rows for empty text", () => {
        expect(parseTsv("")).toEqual([])
    })
})

describe("buildTsv / buildCsv", () => {
    const rect = (r1: number, r2: number, c1: number, c2: number): Rect => ({ r1, r2, c1, c2 })

    it("writes one range row by row", () => {
        expect(buildTsv([rect(0, 1, 0, 1)], coord)).toBe("00\t01\n10\t11")
    })

    it("joins ranges that share the same rows side by side (sorted by column)", () => {
        expect(buildTsv([rect(0, 1, 3, 3), rect(0, 1, 0, 0)], coord)).toBe("00\t03\n10\t13")
    })

    it("stacks ranges that share the same columns (sorted by row)", () => {
        expect(buildTsv([rect(5, 5, 0, 1), rect(0, 0, 0, 1)], coord)).toBe("00\t01\n50\t51")
    })

    it("copies only the last range when ranges share neither rows nor columns", () => {
        expect(buildTsv([rect(0, 0, 0, 0), rect(2, 3, 1, 1)], coord)).toBe("21\n31")
    })

    it("quotes cells that contain the delimiter, a newline or a quote", () => {
        const values = ["a\tb", "x\ny", 'q"q', "a,b"]
        const get = (_r: number, c: number) => values[c] ?? ""
        expect(buildTsv([rect(0, 0, 0, 3)], get)).toBe('"a\tb"\t"x\ny"\t"q""q"\ta,b')
        expect(buildCsv([rect(0, 0, 0, 3)], get)).toBe('a\tb,"x\ny","q""q","a,b"')
    })

    it("round-trips through parseTsv", () => {
        const values = ["plain", "tab\there", "multi\nline", 'quo"te', ""]
        const get = (_r: number, c: number) => values[c] ?? ""
        const text = buildTsv([rect(0, 0, 0, values.length - 1)], get)
        expect(parseTsv(text)).toEqual([values])
    })

    it("returns an empty string for no ranges", () => {
        expect(buildTsv([], coord)).toBe("")
    })

    it("adds a row of names in the same order as the columns", () => {
        const csv = buildCsv([rect(0, 1, 2, 2), rect(0, 1, 0, 0)], coord, (c) => `N,${c}`)
        expect(csv).toBe('"N,0","N,2"\n00,02\n10,12')
    })

    it("tells whether ranges can be joined into one table", () => {
        expect(canJoinRects([rect(0, 1, 0, 1)])).toBe(true)
        expect(canJoinRects([rect(0, 1, 0, 0), rect(0, 1, 3, 3)])).toBe(true)
        expect(canJoinRects([rect(0, 0, 0, 1), rect(4, 5, 0, 1)])).toBe(true)
        expect(canJoinRects([rect(0, 0, 0, 0), rect(2, 2, 2, 2)])).toBe(false)
    })
})

describe("quotes and blank cells", () => {
    it("treats a quote as a wrapper only at the start of a cell", () => {
        expect(parseTsv('5" pipe\tA\n6" pipe\tB')).toEqual([
            ['5" pipe', "A"],
            ['6" pipe', "B"],
        ])
        expect(parseTsv('"A" grade\tx')).toEqual([['"A" grade', "x"]])
        expect(parseTsv('"unclosed\tx\ny')).toEqual([['"unclosed', "x"], ["y"]])
        expect(parseTsv('"a\tb\n""c"""\t""')).toEqual([['a\tb\n"c"', ""]])
    })

    it("keeps a blank last row through copy and paste", () => {
        const column = (values: string[]) =>
            parseTsv(
                buildTsv([{ r1: 0, r2: values.length - 1, c1: 0, c2: 0 }], (r) => values[r] ?? ""),
            )
        expect(column(["a", ""])).toEqual([["a"], [""]])
        expect(column([""])).toEqual([[""]])
        expect(column(["a", "b"])).toEqual([["a"], ["b"]])
    })
})
