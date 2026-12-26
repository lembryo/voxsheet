import { describe, expect, it } from "vitest"
import { fillSeries } from "./series"

describe("fillSeries", () => {
    it("continues evenly spaced numbers", () => {
        expect(fillSeries([1, 2], 3, "number")).toEqual([3, 4, 5])
        expect(fillSeries([10, 5], 3, "number")).toEqual([0, -5, -10])
    })

    it("does not accumulate floating point errors", () => {
        expect(fillSeries([0.1, 0.2, 0.3], 3, "number")).toEqual([0.4, 0.5, 0.6])
        expect(fillSeries([1e-7, 2e-7], 1, "number")).toEqual([3e-7])
    })

    it("repeats a single value, uneven numbers and other types", () => {
        expect(fillSeries([7], 2, "number")).toEqual([7, 7])
        expect(fillSeries([1, 2, 4], 4, "number")).toEqual([1, 2, 4, 1])
        expect(fillSeries([1, null], 2, "number")).toEqual([1, null])
        expect(fillSeries(["1", "2"], 2, "string")).toEqual(["1", "2"])
        expect(fillSeries([1, 2], 2)).toEqual([1, 2])
    })

    it("repeats when copy is set", () => {
        expect(fillSeries([1, 2], 3, "number", { copy: true })).toEqual([1, 2, 1])
    })

    it("keeps numbers stored as text as text, and leaves formatted ones alone", () => {
        expect(fillSeries(["1.50", "2.00"], 2, "number")).toEqual(["2.50", "3.00"])
        expect(fillSeries(["001", "002"], 2, "number")).toEqual(["001", "002"])
    })

    it("continues dates by day, across months and leap days", () => {
        expect(fillSeries(["2026-01-01", "2026-01-02"], 2, "date")).toEqual([
            "2026-01-03",
            "2026-01-04",
        ])
        expect(fillSeries(["2024-02-27", "2024-02-28"], 2, "date")).toEqual([
            "2024-02-29",
            "2024-03-01",
        ])
    })

    it("continues the same day of each month, clamping to the month end", () => {
        expect(fillSeries(["2026-01-15", "2026-02-15"], 2, "date")).toEqual([
            "2026-03-15",
            "2026-04-15",
        ])
        expect(fillSeries(["2025-12-31", "2026-01-31"], 3, "date")).toEqual([
            "2026-02-28",
            "2026-03-31",
            "2026-04-30",
        ])
        expect(fillSeries(["2026-02-01", "2026-01-01"], 1, "date")).toEqual(["2025-12-01"])
    })

    it("continues epoch milliseconds and repeats values that are not ISO dates", () => {
        const day = 86_400_000
        expect(fillSeries([day, day * 2], 1, "date")).toEqual([day * 3])
        expect(fillSeries(["2026/1/1", "2026/1/2"], 2, "date")).toEqual(["2026/1/1", "2026/1/2"])
        expect(fillSeries(["2026-02-30", "2026-02-31"], 1, "date")).toEqual(["2026-02-30"])
    })

    it("handles empty input", () => {
        expect(fillSeries([], 3, "number")).toEqual([])
        expect(fillSeries([1, 2], 0, "number")).toEqual([])
    })
})
