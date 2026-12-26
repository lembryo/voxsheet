import { describe, expect, it } from "vitest"
import { measureMaxElementHeight, scrollScaleOf } from "./scroll"

describe("scrollScaleOf", () => {
    it("is 1 while everything fits", () => {
        expect(scrollScaleOf(1000, 1000, 300)).toBe(1)
        expect(scrollScaleOf(0, 0, 300)).toBe(1)
    })

    it("maps the ends of the real scroll range to the ends of the sheet", () => {
        const scale = scrollScaleOf(28_000_000, 10_000_000, 600)
        expect((10_000_000 - 600) * scale).toBeCloseTo(28_000_000 - 600, 3)
    })
})

describe("measureMaxElementHeight", () => {
    it("uses a safe height where it cannot measure, and leaves nothing behind", () => {
        const before = document.body.childElementCount
        expect(measureMaxElementHeight()).toBe(10_000_000)
        expect(document.body.childElementCount).toBe(before)
    })
})
