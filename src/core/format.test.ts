import { describe, expect, it, vi } from "vitest"
import type { Column } from "../types"
import {
    cellToClipboardText,
    defaultAlign,
    findSelectOption,
    formatCellValue,
    numericValue,
    parseInputValue,
    toDateInputValue,
} from "./format"

describe("defaultAlign", () => {
    it("derives the alignment from the column type", () => {
        expect(defaultAlign("number")).toBe("right")
        expect(defaultAlign("date")).toBe("right")
        expect(defaultAlign("boolean")).toBe("center")
        expect(defaultAlign("string")).toBe("left")
        expect(defaultAlign("select")).toBe("left")
        expect(defaultAlign(undefined)).toBe("left")
    })
})

describe("parseInputValue", () => {
    it("turns empty input into '' for strings and null for every other type", () => {
        expect(parseInputValue("", undefined)).toBe("")
        expect(parseInputValue("", "string")).toBe("")
        expect(parseInputValue("", "number")).toBeNull()
        expect(parseInputValue("", "date")).toBeNull()
        expect(parseInputValue("", "boolean")).toBeNull()
        expect(parseInputValue("", "select")).toBeNull()
    })

    it("parses numbers and ignores thousands separators", () => {
        expect(parseInputValue("1,234.5", "number")).toBe(1234.5)
        expect(parseInputValue("-7", "number")).toBe(-7)
    })

    it("keeps unparsable numbers as the raw string", () => {
        expect(parseInputValue("abc", "number")).toBe("abc")
    })

    it("accepts the documented boolean spellings, ignoring case and spaces", () => {
        for (const s of ["true", "TRUE", "1", "yes", "Y", " y ", "✓"]) {
            expect(parseInputValue(s, "boolean")).toBe(true)
        }
        for (const s of ["false", "False", "0", "no", "N"]) {
            expect(parseInputValue(s, "boolean")).toBe(false)
        }
        expect(parseInputValue("maybe", "boolean")).toBe("maybe")
    })

    it("reads only well-formed numbers", () => {
        expect(parseInputValue(" １２．５ ", "number")).toBe(12.5)
        expect(parseInputValue("-1,234,567.8", "number")).toBe(-1234567.8)
        expect(parseInputValue("1e3", "number")).toBe(1000)
        expect(parseInputValue("  ", "number")).toBeNull()
        for (const raw of ["1,5", "0x10", "Infinity", "12abc", "1e999"]) {
            expect(parseInputValue(raw, "number")).toBe(raw)
            expect(numericValue(raw)).toBeNull()
        }
    })

    it("keeps dates as the raw string", () => {
        expect(parseInputValue("2024-01-31", "date")).toBe("2024-01-31")
        expect(parseInputValue("not a date", "date")).toBe("not a date")
    })

    it("returns epoch milliseconds for a cell that holds them, only for real dates", () => {
        const parse = (raw: string) => parseInputValue(raw, "date", undefined, 0)
        expect(parse("2024-02-29")).toBe(new Date(2024, 1, 29).getTime())
        expect(parse("2024/2/9")).toBe(new Date(2024, 1, 9).getTime())
        for (const raw of ["2024-02-31", "2024-13-01", "item 5"]) expect(parse(raw)).toBe(raw)
        expect(parse("")).toBeNull()
    })

    it("resolves select input by option value, not by label", () => {
        const options = [
            { value: "eng", label: "Engineering" },
            { value: 2, label: "Two" },
        ]
        expect(parseInputValue("eng", "select", options)).toBe("eng")
        // 文字列 "2" は数値の実値 2 に解決する（String で比較）。
        expect(parseInputValue("2", "select", options)).toBe(2)
        // label とは照合しない。
        expect(parseInputValue("Engineering", "select", options)).toBe("Engineering")
    })
})

describe("formatCellValue", () => {
    const col = (c: Partial<Column>): Column => ({ name: "c", ...c })

    it("shows null as an empty string", () => {
        expect(formatCellValue(null, col({}), 0)).toBe("")
        expect(formatCellValue(null, col({ type: "number" }), 0)).toBe("")
    })

    it("shows booleans as a check mark or blank", () => {
        expect(formatCellValue(true, col({ type: "boolean" }), 0)).toBe("✓")
        expect(formatCellValue(false, col({ type: "boolean" }), 0)).toBe("")
        expect(formatCellValue(1, col({ type: "boolean" }), 0)).toBe("✓")
        expect(formatCellValue(0, col({ type: "boolean" }), 0)).toBe("")
        // 読めなかった入力は、✓ にせずそのまま見せる。
        expect(formatCellValue("nope", col({ type: "boolean" }), 0)).toBe("nope")
    })

    it("shows date strings as-is and epoch milliseconds as YYYY-MM-DD", () => {
        expect(formatCellValue("2024-01-31", col({ type: "date" }), 0)).toBe("2024-01-31")
        // epoch ミリ秒は利用者の時刻帯の日付にする（編集欄の初期値も同じ）。
        const ms = new Date(2024, 0, 31).getTime()
        expect(formatCellValue(ms, col({ type: "date" }), 0)).toBe("2024-01-31")
        expect(toDateInputValue(ms)).toBe("2024-01-31")
    })

    it("shows the label of the matching select option, else the raw value", () => {
        const c = col({
            type: "select",
            options: [{ value: "eng", label: "Engineering" }, { value: "x" }],
        })
        expect(formatCellValue("eng", c, 0)).toBe("Engineering")
        expect(formatCellValue("x", c, 0)).toBe("x")
        expect(formatCellValue("unknown", c, 0)).toBe("unknown")
    })

    it("applies a number format only to number values", () => {
        const c = col({
            type: "number",
            format: { kind: "number", options: { minimumFractionDigits: 2, useGrouping: false } },
        })
        expect(formatCellValue(3, c, 0)).toBe(
            new Intl.NumberFormat(undefined, {
                minimumFractionDigits: 2,
                useGrouping: false,
            }).format(3),
        )
        // 数値でない値（入力ミスで残った文字列など）はそのまま出す。
        expect(formatCellValue("abc", c, 0)).toBe("abc")
    })

    it("formats a date-only string as that date in every time zone", () => {
        const format = {
            kind: "date" as const,
            options: { timeZone: "America/New_York", day: "numeric" as const },
        }
        const c = col({ type: "date", format })
        expect(formatCellValue("2024-01-31", c, 0)).toContain("31")
        expect(formatCellValue("2024-01-31T00:00:00Z", c, 0)).toContain("30")
    })

    it("falls back to the type default when a date format cannot parse the value", () => {
        const c = col({ type: "date", format: { kind: "date", options: { year: "numeric" } } })
        expect(formatCellValue("not a date", c, 0)).toBe("not a date")
        // Date は数字を含む文字列を日付と解釈することがある。
        expect(formatCellValue("item 5", c, 0)).toBe("item 5")
        expect(formatCellValue("2024/1/31", c, 0)).toContain("2024")
    })

    it("calls a function format for every value, including null", () => {
        const format = vi.fn((v: unknown) => `<${String(v)}>`)
        const c = col({ format })
        expect(formatCellValue(null, c, 3)).toBe("<null>")
        expect(format).toHaveBeenCalledWith(null, { column: c, row: 3 })
    })
})

describe("toDateInputValue", () => {
    it("normalizes cell values for input[type=date]", () => {
        expect(toDateInputValue(null)).toBe("")
        expect(toDateInputValue("2024-01-31T10:00")).toBe("2024-01-31")
        expect(toDateInputValue("2024/1/5")).toBe("2024-01-05")
        expect(toDateInputValue(new Date(2024, 0, 31).getTime())).toBe("2024-01-31")
        expect(toDateInputValue(true)).toBe("")
        expect(toDateInputValue("not a date")).toBe("")
    })

    it("uses the user's date for a date-time with an offset", () => {
        const evening = new Date(2024, 0, 31, 23, 30)
        const morning = new Date(2024, 0, 31, 0, 30)
        expect(toDateInputValue(evening.toISOString())).toBe("2024-01-31")
        expect(toDateInputValue(morning.toISOString())).toBe("2024-01-31")
    })
})

describe("cellToClipboardText", () => {
    it("serializes raw values for the clipboard", () => {
        expect(cellToClipboardText(null)).toBe("")
        expect(cellToClipboardText(true)).toBe("true")
        expect(cellToClipboardText(false)).toBe("false")
        expect(cellToClipboardText(1234.5)).toBe("1234.5")
        expect(cellToClipboardText("a")).toBe("a")
    })

    it("keeps epoch dates through copy and paste, with and without a time", () => {
        const day = new Date(2024, 0, 31).getTime()
        const time = new Date(2024, 0, 31, 9, 15, 30, 5).getTime()
        expect(cellToClipboardText(day, "date")).toBe("2024-01-31")
        for (const ms of [day, time]) {
            expect(parseInputValue(cellToClipboardText(ms, "date"), "date", undefined, 0)).toBe(ms)
        }
        expect(cellToClipboardText(NaN, "date")).toBe("NaN")
        // 日付の列でなければ、数値のまま。
        expect(cellToClipboardText(day, "number")).toBe(String(day))
    })
})

describe("numericValue", () => {
    it("reads numbers and numeric strings for selection stats", () => {
        expect(numericValue(5)).toBe(5)
        expect(numericValue("1,000")).toBe(1000)
        expect(numericValue("x")).toBeNull()
        expect(numericValue("  ")).toBeNull()
        expect(numericValue(true)).toBeNull()
        expect(numericValue(null)).toBeNull()
    })
})

describe("findSelectOption", () => {
    it("returns undefined without options", () => {
        expect(findSelectOption(undefined, "a")).toBeUndefined()
    })
})
