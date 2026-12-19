import { describe, expect, it, vi } from "vitest"
import { createRef, useState } from "react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { VoxSheet } from "./VoxSheet"
import type { Column, FetchRowsFn, Selection, VoxSheetHandle } from "./types"

// ドキュメント（README / docs）に書いた振る舞いを確かめるテスト。

/** total 行 × cols 列。セル値は `r{row}c{col}`。 */
const makeFetchRows =
    (total: number, cols = 1): FetchRowsFn =>
    async ({ offset, limit }) => {
        const count = Math.max(0, Math.min(limit, total - offset))
        return {
            data: Array.from({ length: count }, (_, i) =>
                Array.from({ length: cols }, (_, c) => `r${offset + i}c${c}`),
            ),
            ids: Array.from({ length: count }, (_, i) => offset + i + 1),
            ordinals: Array.from({ length: count }, (_, i) => offset + i + 1),
            total,
        }
    }

const waitForRows = async (container: HTMLElement, text = "r0c0") =>
    waitFor(() => expect(container.querySelector(".vox-body")?.textContent).toContain(text))

const cell = (index: number) => screen.getAllByRole("gridcell")[index] as HTMLElement
const grid = () => screen.getByRole("grid")

describe("validate", () => {
    it("is not called for pasted values", async () => {
        const validate = vi.fn(() => false)
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A", validate }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(0))
        fireEvent.paste(grid(), { clipboardData: { getData: () => "pasted" } })
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("pasted"),
        )
        expect(validate).not.toHaveBeenCalled()
    })

    it("shows 'Invalid value' when it returns false", async () => {
        const notify = vi.fn().mockReturnValue("id")
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A", validate: () => false }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                platform={{ notify }}
            />,
        )
        await waitForRows(container)
        fireEvent.doubleClick(cell(0))
        const input = container.querySelector(".vox-cell-input") as HTMLInputElement
        fireEvent.change(input, { target: { value: "x" } })
        fireEvent.keyDown(input, { key: "Enter" })
        expect(notify).toHaveBeenCalledWith("error", "Invalid value")
    })
})

describe("editing keys", () => {
    it("cancels the edit with Esc", async () => {
        const onCellChange = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                onCellChange={onCellChange}
            />,
        )
        await waitForRows(container)
        fireEvent.doubleClick(cell(0))
        const input = container.querySelector(".vox-cell-input") as HTMLInputElement
        fireEvent.change(input, { target: { value: "changed" } })
        fireEvent.keyDown(input, { key: "Escape" })
        expect(container.querySelector(".vox-cell-input")).toBeNull()
        expect(onCellChange).not.toHaveBeenCalled()
        expect(container.querySelector(".vox-body")?.textContent).toContain("r0c0")
    })

    it("commits with Tab and moves right", async () => {
        const onSelectionChange = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }, { name: "B" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5, 2)}
                onSelectionChange={onSelectionChange}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(0))
        fireEvent.mouseUp(window)
        fireEvent.doubleClick(cell(0))
        const input = container.querySelector(".vox-cell-input") as HTMLInputElement
        fireEvent.change(input, { target: { value: "v" } })
        fireEvent.keyDown(input, { key: "Tab" })
        expect(container.querySelector(".vox-cell-input")).toBeNull()
        expect(onSelectionChange).toHaveBeenLastCalledWith([
            { start: { row: 0, col: 1 }, end: { row: 0, col: 1 } },
        ])
    })

    it("opens the dropdown without using the typed character on select columns", async () => {
        const columns: Column[] = [{ name: "S", type: "select", options: [{ value: "a" }] }]
        const { container } = render(
            <VoxSheet columns={columns} totalRows={1} fetchRows={makeFetchRows(1)} />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(0))
        fireEvent.mouseUp(window)
        fireEvent.keyDown(grid(), { key: "x" })
        const select = container.querySelector("select.vox-cell-select") as HTMLSelectElement
        expect(select).not.toBeNull()
        // 打った "x" は値に入らない（元の値のまま開く）。
        expect(select.value).not.toBe("x")
    })

    it("extends the selection only with Shift+arrow, not Shift+End", async () => {
        const onSelectionChange = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }, { name: "B" }, { name: "C" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5, 3)}
                onSelectionChange={onSelectionChange}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(0))
        fireEvent.mouseUp(window)
        fireEvent.keyDown(grid(), { key: "ArrowRight", shiftKey: true })
        expect(onSelectionChange).toHaveBeenLastCalledWith([
            { start: { row: 0, col: 0 }, end: { row: 0, col: 1 } },
        ])
        fireEvent.keyDown(grid(), { key: "End", shiftKey: true })
        expect(onSelectionChange).toHaveBeenLastCalledWith([
            { start: { row: 0, col: 2 }, end: { row: 0, col: 2 } },
        ])
    })
})

describe("onAppendRow on Enter", () => {
    it("asks for one row when Enter is pressed on the last row", async () => {
        const onAppendRow = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={2}
                fetchRows={makeFetchRows(2)}
                onAppendRow={onAppendRow}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(1))
        fireEvent.mouseUp(window)
        fireEvent.keyDown(grid(), { key: "Enter" })
        expect(onAppendRow).toHaveBeenCalledWith(2, 1)
    })

    it("does not ask in readOnly", async () => {
        const onAppendRow = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={2}
                fetchRows={makeFetchRows(2)}
                onAppendRow={onAppendRow}
                readOnly
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(1))
        fireEvent.mouseUp(window)
        fireEvent.keyDown(grid(), { key: "Enter" })
        expect(onAppendRow).not.toHaveBeenCalled()
    })
})

describe("discarding edits", () => {
    const Harness = ({ initial }: { initial: Column[] }) => {
        const [columns, setColumns] = useState(initial)
        return (
            <>
                <button type="button" onClick={() => setColumns([{ name: "renamed" }])}>
                    rename
                </button>
                <button type="button" onClick={() => setColumns([{ name: "A", width: 200 }])}>
                    widen
                </button>
                <VoxSheet columns={columns} totalRows={5} fetchRows={makeFetchRows(5)} />
            </>
        )
    }

    const editFirstCell = (container: HTMLElement) => {
        fireEvent.doubleClick(cell(0))
        const input = container.querySelector(".vox-cell-input") as HTMLInputElement
        fireEvent.change(input, { target: { value: "edited" } })
        fireEvent.keyDown(input, { key: "Enter" })
    }

    it("discards uncommitted edits when a column is renamed", async () => {
        const { container } = render(<Harness initial={[{ name: "A" }]} />)
        await waitForRows(container)
        editFirstCell(container)
        expect(container.querySelectorAll(".vox-cell--dirty").length).toBe(1)
        fireEvent.click(screen.getByText("rename"))
        await waitForRows(container)
        expect(container.querySelectorAll(".vox-cell--dirty").length).toBe(0)
    })

    it("keeps edits when only the column width changes", async () => {
        const { container } = render(<Harness initial={[{ name: "A" }]} />)
        await waitForRows(container)
        editFirstCell(container)
        fireEvent.click(screen.getByText("widen"))
        expect(container.querySelectorAll(".vox-cell--dirty").length).toBe(1)
        expect(container.querySelector(".vox-body")?.textContent).toContain("edited")
    })

    it("keeps edits across invalidate()", async () => {
        const ref = createRef<VoxSheetHandle>()
        const fetchRows = vi.fn(makeFetchRows(5))
        const { container } = render(
            <VoxSheet ref={ref} columns={[{ name: "A" }]} totalRows={5} fetchRows={fetchRows} />,
        )
        await waitForRows(container)
        editFirstCell(container)
        const callsBefore = fetchRows.mock.calls.length
        act(() => ref.current?.invalidate())
        // 取り直しが実際に走り、表示が戻るまで待つ。
        await waitFor(() => expect(fetchRows.mock.calls.length).toBeGreaterThan(callsBefore))
        await waitForRows(container, "r1c0")
        expect(ref.current?.getLocalEdits()).toEqual([
            { row: 0, col: 0, oldValue: "r0c0", newValue: "edited" },
        ])
        expect(container.querySelector(".vox-body")?.textContent).toContain("edited")
    })
})

describe("readOnly", () => {
    it("keeps header actions but hides the fill handle and ignores Delete", async () => {
        const onAddColumn = vi.fn()
        const onColumnRename = vi.fn()
        const onCellChange = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                readOnly
                onAddColumn={onAddColumn}
                onColumnRename={onColumnRename}
                onCellChange={onCellChange}
            />,
        )
        await waitForRows(container)
        fireEvent.click(container.querySelector(".vox-add-column") as HTMLElement)
        expect(onAddColumn).toHaveBeenCalledWith(1)

        fireEvent.doubleClick(container.querySelector(".vox-header-label") as HTMLElement)
        const headerInput = container.querySelector(
            ".vox-header .vox-cell-input",
        ) as HTMLInputElement
        fireEvent.change(headerInput, { target: { value: "B" } })
        fireEvent.keyDown(headerInput, { key: "Enter" })
        expect(onColumnRename).toHaveBeenCalledWith(0, "B")

        fireEvent.mouseDown(cell(0))
        fireEvent.mouseUp(window)
        expect(container.querySelector(".vox-fill-handle")).toBeNull()
        fireEvent.keyDown(grid(), { key: "Delete" })
        expect(onCellChange).not.toHaveBeenCalled()
    })

    it("offers only Copy and Export in the context menu", async () => {
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                readOnly
                onInsertRow={() => {}}
                onDeleteRows={() => {}}
            />,
        )
        await waitForRows(container)
        fireEvent.contextMenu(cell(0))
        const items = screen.getAllByRole("menuitem").map((el) => el.textContent)
        expect(items).toEqual(["Copy", "Export selection as CSV"])
    })
})

describe("context menu", () => {
    it("shows row items only when their callbacks are given", async () => {
        const onInsertRow = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                onInsertRow={onInsertRow}
            />,
        )
        await waitForRows(container)
        fireEvent.contextMenu(cell(2))
        const labels = screen.getAllByRole("menuitem").map((el) => el.textContent)
        expect(labels).toContain("Insert row above")
        expect(labels).not.toContain("Delete rows")
        fireEvent.click(screen.getByRole("menuitem", { name: "Insert row below" }))
        expect(onInsertRow).toHaveBeenCalledWith(2, "below")
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("clamps to the viewport and follows a reopen at a new position", async () => {
        const { container } = render(
            <VoxSheet columns={[{ name: "A" }]} totalRows={5} fetchRows={makeFetchRows(5)} />,
        )
        await waitForRows(container)
        // jsdom の要素は 0×0 なので、右下の限界は (innerWidth - 4, innerHeight - 4)。
        fireEvent.contextMenu(cell(0), { clientX: 5000, clientY: 5000 })
        const menu = screen.getByRole("menu")
        await waitFor(() => {
            expect(menu.style.left).toBe(`${window.innerWidth - 4}px`)
            expect(menu.style.top).toBe(`${window.innerHeight - 4}px`)
        })
        // 開いたまま別のセルで右クリック → 新しい位置へ移る（クランプ不要ならそのまま）。
        fireEvent.contextMenu(cell(1), { clientX: 10, clientY: 20 })
        await waitFor(() => {
            expect(screen.getByRole("menu").style.left).toBe("10px")
            expect(screen.getByRole("menu").style.top).toBe("20px")
        })
    })

    it("can be operated from the keyboard and closes with Esc", async () => {
        const { container } = render(
            <VoxSheet columns={[{ name: "A" }]} totalRows={5} fetchRows={makeFetchRows(5)} />,
        )
        await waitForRows(container)
        fireEvent.contextMenu(cell(0))
        const menu = screen.getByRole("menu")
        const enabled = Array.from(
            menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
        )
        expect(document.activeElement).toBe(enabled[0])
        fireEvent.keyDown(menu, { key: "ArrowDown" })
        expect(document.activeElement).toBe(enabled[1])
        fireEvent.keyDown(menu, { key: "ArrowUp" })
        fireEvent.keyDown(menu, { key: "ArrowUp" })
        expect(document.activeElement).toBe(enabled[enabled.length - 1])
        fireEvent.keyDown(menu, { key: "Escape" })
        expect(screen.queryByRole("menu")).toBeNull()
    })
})

describe("autofill", () => {
    it("fills down by dragging and reports toEnd: false", async () => {
        const onAutoFill = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                onAutoFill={onAutoFill}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(0))
        fireEvent.mouseUp(window)
        fireEvent.mouseDown(container.querySelector(".vox-fill-handle") as HTMLElement)
        fireEvent.mouseEnter(cell(2))
        fireEvent.mouseUp(window)
        const source: Selection = { start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }
        expect(onAutoFill).toHaveBeenCalledWith({
            sourceRange: source,
            direction: "down",
            toEnd: false,
        })
        await waitFor(() => expect(container.querySelectorAll(".vox-cell--dirty").length).toBe(2))
        const texts = screen
            .getAllByRole("gridcell")
            .slice(0, 3)
            .map((el) => el.textContent)
        expect(texts).toEqual(["r0c0", "r0c0", "r0c0"])
    })

    it("only reports (without filling) on a double-click of the handle", async () => {
        const onAutoFill = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                onAutoFill={onAutoFill}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(1))
        fireEvent.mouseUp(window)
        fireEvent.doubleClick(container.querySelector(".vox-fill-handle") as HTMLElement)
        expect(onAutoFill).toHaveBeenCalledWith({
            sourceRange: { start: { row: 1, col: 0 }, end: { row: 1, col: 0 } },
            direction: "down",
            toEnd: true,
        })
        expect(container.querySelectorAll(".vox-cell--dirty").length).toBe(0)
    })
})

describe("clipboard and limits", () => {
    it("writes the copy synchronously for loaded cells, as raw values", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined)
        const fetchRows: FetchRowsFn = async () => ({
            data: [[1234.5, true]],
            ids: [1],
            ordinals: [1],
            total: 1,
        })
        const { container } = render(
            <VoxSheet
                columns={[
                    {
                        name: "N",
                        type: "number",
                        format: { kind: "number", options: { style: "currency", currency: "USD" } },
                    },
                    { name: "B", type: "boolean" },
                ]}
                totalRows={1}
                fetchRows={fetchRows}
                platform={{ clipboard: { writeText } }}
            />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("✓"),
        )
        fireEvent.mouseDown(cell(0))
        fireEvent.mouseEnter(cell(1))
        fireEvent.mouseUp(window)
        fireEvent.keyDown(grid(), { key: "c", ctrlKey: true })
        // await を挟まずに書き込む（ブラウザのユーザー操作の期限内）。
        expect(writeText).toHaveBeenCalledWith("1234.5\ttrue")
    })

    it("asks before copying more than 100 000 cells and stops when declined", async () => {
        const confirm = vi.fn().mockResolvedValue(false)
        const writeText = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={200_000}
                fetchRows={makeFetchRows(200_000)}
                platform={{ confirm, clipboard: { writeText } }}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(0))
        fireEvent.mouseUp(window)
        fireEvent.keyDown(grid(), { key: "a", ctrlKey: true })
        fireEvent.keyDown(grid(), { key: "c", ctrlKey: true })
        await waitFor(() => expect(confirm).toHaveBeenCalled())
        expect(writeText).not.toHaveBeenCalled()
    })

    it("refuses to paste more than 100 000 cells", async () => {
        const notify = vi.fn().mockReturnValue("id")
        const onCellChange = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                platform={{ notify }}
                labels={{ selectionTooLarge: "TOO LARGE" }}
                onCellChange={onCellChange}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(0))
        const text = Array.from({ length: 100_001 }, () => "x").join("\n")
        fireEvent.paste(grid(), { clipboardData: { getData: () => text } })
        await waitFor(() => expect(notify).toHaveBeenCalledWith("error", "TOO LARGE"))
        expect(onCellChange).not.toHaveBeenCalled()
    })

    it("reports clipboard failures with phase 'clipboard'", async () => {
        const onError = vi.fn()
        const error = new Error("denied")
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                platform={{ clipboard: { writeText: () => Promise.reject(error) } }}
                onError={onError}
            />,
        )
        await waitForRows(container)
        fireEvent.mouseDown(cell(0))
        fireEvent.mouseUp(window)
        fireEvent.keyDown(grid(), { key: "c", ctrlKey: true })
        await waitFor(() => expect(onError).toHaveBeenCalledWith(error, { phase: "clipboard" }))
    })

    it("reports fetch failures with phase 'fetch'", async () => {
        const onError = vi.fn()
        const error = new Error("offline")
        render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={() => Promise.reject(error)}
                onError={onError}
            />,
        )
        await waitFor(() => expect(onError).toHaveBeenCalledWith(error, { phase: "fetch" }))
    })
})

describe("selection stats", () => {
    it("sums numeric cells and reports null without a selection", async () => {
        const onSelectionStats = vi.fn()
        const fetchRows: FetchRowsFn = async () => ({
            data: [[1], [2], ["x"]],
            ids: [1, 2, 3],
            ordinals: [1, 2, 3],
            total: 3,
        })
        const { container } = render(
            <VoxSheet
                columns={[{ name: "N", type: "number" }]}
                totalRows={3}
                fetchRows={fetchRows}
                onSelectionStats={onSelectionStats}
            />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("x"),
        )
        expect(onSelectionStats).toHaveBeenLastCalledWith(null)
        fireEvent.mouseDown(cell(0))
        fireEvent.mouseEnter(cell(2))
        fireEvent.mouseUp(window)
        expect(onSelectionStats).toHaveBeenLastCalledWith({
            count: 3,
            numericCount: 2,
            sum: 3,
            average: 1.5,
            partial: undefined,
        })
    })
})

describe("imperative handle", () => {
    it("ignores startEdit on cells that cannot be edited", async () => {
        const ref = createRef<VoxSheetHandle>()
        const { container } = render(
            <VoxSheet
                ref={ref}
                columns={[{ name: "A", editable: false }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
            />,
        )
        await waitForRows(container)
        act(() => ref.current?.startEdit(0, 0))
        expect(container.querySelector(".vox-cell-input")).toBeNull()
    })

    it("opens the editor through startEdit on editable cells", async () => {
        const ref = createRef<VoxSheetHandle>()
        const { container } = render(
            <VoxSheet
                ref={ref}
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
            />,
        )
        await waitForRows(container)
        act(() => ref.current?.startEdit(0, 0))
        expect(container.querySelector(".vox-cell-input")).not.toBeNull()
    })

    it("clearLocalEdits also clears the undo history", async () => {
        const ref = createRef<VoxSheetHandle>()
        const onCellChange = vi.fn()
        const { container } = render(
            <VoxSheet
                ref={ref}
                columns={[{ name: "A" }]}
                totalRows={5}
                fetchRows={makeFetchRows(5)}
                onCellChange={onCellChange}
            />,
        )
        await waitForRows(container)
        fireEvent.doubleClick(cell(0))
        const input = container.querySelector(".vox-cell-input") as HTMLInputElement
        fireEvent.change(input, { target: { value: "e" } })
        fireEvent.keyDown(input, { key: "Enter" })
        expect(onCellChange).toHaveBeenCalledTimes(1)
        act(() => ref.current?.clearLocalEdits())
        // 履歴が消えていれば、undo / redo は何もしない（セルの変更通知も来ない）。
        act(() => ref.current?.undo())
        act(() => ref.current?.redo())
        expect(onCellChange).toHaveBeenCalledTimes(1)
        expect(ref.current?.getLocalEdits()).toEqual([])
        expect(container.querySelector(".vox-body")?.textContent).toContain("r0c0")
    })
})
