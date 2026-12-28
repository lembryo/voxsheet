import { describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import type { CellValue } from "../types"
import { useEditBuffer } from "./useEditBuffer"

/** 元データ（row 0..9 の各列 = "base r c"）。 */
const base = (r: number, c: number): CellValue => `base ${r} ${c}`

const setup = () => {
    const onCellChange = vi.fn()
    const onDirtyChange = vi.fn()
    const hook = renderHook(() => useEditBuffer({ onCellChange, onDirtyChange }))
    return { hook, onCellChange, onDirtyChange }
}

describe("useEditBuffer", () => {
    it("records an edit, reports dirty, and returns it from getLocalEdits", () => {
        const { hook, onDirtyChange } = setup()
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 1, col: 0, oldValue: base(1, 0), newValue: "x" }],
                base,
            ),
        )
        expect(hook.result.current.getEditedValue(1, 0)).toBe("x")
        expect(hook.result.current.isDirty(1, 0)).toBe(true)
        expect(onDirtyChange).toHaveBeenLastCalledWith(true)
        expect(hook.result.current.getLocalEdits()).toEqual([
            { row: 1, col: 0, oldValue: "base 1 0", newValue: "x" },
        ])
    })

    it("treats several cells as one undo step and restores them together", () => {
        const { hook, onDirtyChange } = setup()
        act(() =>
            hook.result.current.applyEdits(
                [
                    { row: 0, col: 0, oldValue: base(0, 0), newValue: "a" },
                    { row: 0, col: 1, oldValue: base(0, 1), newValue: "b" },
                ],
                base,
            ),
        )
        act(() => hook.result.current.undo())
        expect(hook.result.current.isDirty(0, 0)).toBe(false)
        expect(hook.result.current.isDirty(0, 1)).toBe(false)
        expect(onDirtyChange).toHaveBeenLastCalledWith(false)
        act(() => hook.result.current.redo())
        expect(hook.result.current.getEditedValue(0, 0)).toBe("a")
        expect(hook.result.current.getEditedValue(0, 1)).toBe("b")
    })

    it("clears the dirty mark when the value goes back to the original", () => {
        const { hook } = setup()
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 0, col: 0, oldValue: base(0, 0), newValue: "x" }],
                base,
            ),
        )
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 0, col: 0, oldValue: "x", newValue: "base 0 0" }],
                base,
            ),
        )
        expect(hook.result.current.isDirty(0, 0)).toBe(false)
        expect(hook.result.current.getLocalEdits()).toEqual([])
    })

    it("reports the original value (not the previous one) as oldValue, also on undo", () => {
        const { hook, onCellChange } = setup()
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 0, col: 0, oldValue: base(0, 0), newValue: "x" }],
                base,
            ),
        )
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 0, col: 0, oldValue: "x", newValue: "y" }],
                base,
            ),
        )
        expect(onCellChange).toHaveBeenLastCalledWith({
            row: 0,
            col: 0,
            oldValue: "base 0 0",
            newValue: "y",
        })
        act(() => hook.result.current.undo())
        expect(onCellChange).toHaveBeenLastCalledWith({
            row: 0,
            col: 0,
            oldValue: "base 0 0",
            newValue: "x",
        })
        expect(hook.result.current.getEditedValue(0, 0)).toBe("x")
    })

    it("drops edits whose original value is unknown on undo instead of writing null", () => {
        const { hook } = setup()
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 500, col: 0, oldValue: null, newValue: "pasted" }],
                () => null,
                () => false,
            ),
        )
        expect(hook.result.current.getLocalEdits()).toEqual([
            { row: 500, col: 0, oldValue: null, newValue: "pasted" },
        ])
        act(() => hook.result.current.undo())
        // 編集自体が取り消され、下位のデータ（サーバの値）が見えるようになる。
        expect(hook.result.current.getEditedValue(500, 0)).toBeUndefined()
        act(() => hook.result.current.redo())
        expect(hook.result.current.getEditedValue(500, 0)).toBe("pasted")
    })

    it("starts a new branch after undo (redo history is dropped)", () => {
        const { hook } = setup()
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 0, col: 0, oldValue: base(0, 0), newValue: "a" }],
                base,
            ),
        )
        act(() => hook.result.current.undo())
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 0, col: 0, oldValue: base(0, 0), newValue: "b" }],
                base,
            ),
        )
        expect(hook.result.current.canRedo()).toBe(false)
    })

    it("keeps at most 200 undo steps", () => {
        const { hook } = setup()
        act(() => {
            for (let i = 0; i < 205; i++) {
                hook.result.current.applyEdits(
                    [{ row: i, col: 0, oldValue: base(i, 0), newValue: "x" }],
                    base,
                )
            }
        })
        let steps = 0
        act(() => {
            while (hook.result.current.canUndo()) {
                hook.result.current.undo()
                steps++
            }
        })
        expect(steps).toBe(200)
        // 最初の 5 操作は履歴から落ちているので、編集として残る。
        expect(hook.result.current.getLocalEdits().length).toBe(5)
    })

    it("clears edits and history and reports not dirty", () => {
        const { hook, onDirtyChange } = setup()
        act(() =>
            hook.result.current.applyEdits(
                [{ row: 0, col: 0, oldValue: base(0, 0), newValue: "a" }],
                base,
            ),
        )
        act(() => hook.result.current.clear())
        expect(hook.result.current.getLocalEdits()).toEqual([])
        expect(hook.result.current.canUndo()).toBe(false)
        expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    })

    it("keeps what was typed or reverted while the edits were being saved", () => {
        const { hook, onDirtyChange } = setup()
        const edit = (row: number, newValue: CellValue) =>
            act(() =>
                hook.result.current.applyEdits(
                    [{ row, col: 0, oldValue: base(row, 0), newValue }],
                    base,
                ),
            )
        for (const row of [0, 1, 2]) edit(row, "saved")
        const saved = hook.result.current.getLocalEdits()
        edit(1, "typed later")
        edit(2, base(2, 0))
        edit(3, "new")
        act(() => hook.result.current.clear(saved))
        expect(hook.result.current.getLocalEdits().sort((a, b) => a.row - b.row)).toEqual([
            { row: 1, col: 0, oldValue: "saved", newValue: "typed later" },
            { row: 2, col: 0, oldValue: "saved", newValue: "base 2 0" },
            { row: 3, col: 0, oldValue: "base 3 0", newValue: "new" },
        ])
        expect(hook.result.current.canUndo()).toBe(false)
        expect(onDirtyChange).toHaveBeenLastCalledWith(true)
        // 保存した値に戻せば、未保存ではなくなる。
        edit(1, "saved")
        expect(hook.result.current.isDirty(1, 0)).toBe(false)
    })

    it("ignores an empty edit list (no undo step, no dirty change)", () => {
        const { hook, onDirtyChange } = setup()
        act(() => hook.result.current.applyEdits([], base))
        expect(hook.result.current.canUndo()).toBe(false)
        expect(onDirtyChange).not.toHaveBeenCalled()
    })
})

describe("cells whose row is not loaded", () => {
    const edit = (newValue: CellValue) => [{ row: 5, col: 0, oldValue: null, newValue }]
    const unknown = () => false

    it("goes back one step at a time", () => {
        const { hook, onCellChange } = setup()
        act(() => hook.result.current.applyEdits(edit("A"), base, unknown))
        act(() => hook.result.current.applyEdits(edit("B"), base, unknown))
        act(() => void hook.result.current.undo())
        expect(hook.result.current.getEditedValue(5, 0)).toBe("A")
        const calls = onCellChange.mock.calls.length
        act(() => void hook.result.current.undo())
        expect(hook.result.current.getLocalEdits()).toEqual([])
        // 元の値が分からないので、null を書かせる通知は出さない。
        expect(onCellChange.mock.calls.length).toBe(calls)
        act(() => void hook.result.current.redo())
        act(() => void hook.result.current.redo())
        expect(hook.result.current.getEditedValue(5, 0)).toBe("B")
    })

    it("does not turn the server's value into null when the row arrives in between", () => {
        const { hook, onCellChange } = setup()
        act(() => hook.result.current.applyEdits(edit("p"), base, unknown))
        act(() => hook.result.current.applyEdits(edit("q"), base))
        act(() => void hook.result.current.undo())
        act(() => void hook.result.current.undo())
        expect(hook.result.current.getLocalEdits()).toEqual([])
        expect(onCellChange).toHaveBeenLastCalledWith(
            expect.objectContaining({ newValue: "base 5 0" }),
        )
    })

    it("keeps the known original after the row leaves the cache", () => {
        const { hook } = setup()
        act(() => hook.result.current.applyEdits(edit("x"), base))
        act(() => hook.result.current.applyEdits(edit("y"), base, unknown))
        expect(hook.result.current.getLocalEdits()).toEqual([
            { row: 5, col: 0, oldValue: "base 5 0", newValue: "y" },
        ])
        act(() => void hook.result.current.undo())
        expect(hook.result.current.getEditedValue(5, 0)).toBe("x")
        act(() => void hook.result.current.undo())
        expect(hook.result.current.isDirty(5, 0)).toBe(false)
    })

    it("restores an empty original value (null) as such", () => {
        const { hook, onCellChange } = setup()
        act(() => hook.result.current.applyEdits(edit("x"), () => null))
        act(() => void hook.result.current.undo())
        expect(hook.result.current.isDirty(5, 0)).toBe(false)
        expect(onCellChange).toHaveBeenLastCalledWith(expect.objectContaining({ newValue: null }))
    })
})
