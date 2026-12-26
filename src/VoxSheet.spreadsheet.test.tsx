import { describe, expect, it, vi } from "vitest"
import { createRef, useState } from "react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { VoxSheet } from "./VoxSheet"
import type { CellValue, Column, FetchRowsFn, VoxSheetHandle, VoxSheetProps } from "./types"

// Excel に近い操作（キー・オートフィル・列見出しのメニューとドラッグ・表示倍率など）のテスト。

const fromData =
    (data: CellValue[][]): FetchRowsFn =>
    async ({ offset, limit }) => {
        const slice = data.slice(offset, offset + limit)
        return {
            data: slice,
            ids: slice.map((_, i) => offset + i + 1),
            ordinals: slice.map((_, i) => offset + i + 1),
            total: data.length,
        }
    }

const cols = (...names: string[]): Column[] => names.map((name) => ({ name }))
const grid = () => screen.getByRole("grid")
const key = (k: string, init: object = {}) => fireEvent.keyDown(grid(), { key: k, ...init })

const setup = async (data: CellValue[][], props: Partial<VoxSheetProps> = {}) => {
    const ref = createRef<VoxSheetHandle>()
    const columns = props.columns ?? cols(...data[0]!.map((_, i) => `C${i}`))
    const view = render(
        <VoxSheet
            ref={ref}
            totalRows={data.length}
            fetchRows={fromData(data)}
            {...props}
            columns={columns}
        />,
    )
    await waitFor(() => expect(ref.current?.getCellValue(0, 0)).not.toBeUndefined())
    const at = (row: number, col: number) =>
        view.container
            .querySelectorAll<HTMLElement>(".vox-body .vox-row")
            [row]!.querySelectorAll(".vox-cell")[col] as HTMLElement
    const click = (row: number, col: number, init: object = {}) => {
        fireEvent.mouseDown(at(row, col), init)
        fireEvent.mouseUp(window)
    }
    const values = () => data.map((line, r) => line.map((_, c) => ref.current!.getCellValue(r, c)))
    const editor = () =>
        view.container.querySelector(".vox-cell-input") as HTMLInputElement | HTMLTextAreaElement
    const selection = () => {
        const sel = ref.current!.getSelection()
        return sel.map((s) => [s.start.row, s.start.col, s.end.row, s.end.col])
    }
    const active = () => {
        const cell = ref.current!.getActiveCell()
        return cell && [cell.row, cell.col]
    }
    return {
        ...view,
        ref: ref as { current: VoxSheetHandle },
        at,
        click,
        values,
        editor,
        selection,
        active,
    }
}

const letters = (rows: number, columns: number): CellValue[][] =>
    Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => `${r}-${c}`))

describe("active cell and cell values", () => {
    it("reports the active cell, only when it changes", async () => {
        const onActiveCellChange = vi.fn()
        const { click, active } = await setup(letters(4, 2), { onActiveCellChange })
        expect(onActiveCellChange).not.toHaveBeenCalled()
        expect(active()).toBeNull()
        click(1, 1)
        click(1, 1)
        expect(onActiveCellChange.mock.calls).toEqual([[{ row: 1, col: 1 }]])
        expect(active()).toEqual([1, 1])
    })

    it("keeps the active cell while the selection is extended", async () => {
        const { click, selection, active } = await setup(letters(5, 3))
        click(1, 0)
        key("ArrowDown", { shiftKey: true })
        key("ArrowRight", { shiftKey: true })
        expect(active()).toEqual([1, 0])
        expect(selection()).toEqual([[1, 0, 2, 1]])
        // 続けて Shift+クリックしても、起点は最初のセルのまま。
        click(4, 2, { shiftKey: true })
        expect(selection()).toEqual([[1, 0, 4, 2]])
        expect(active()).toEqual([1, 0])
    })

    it("follows setSelection only when it would be left outside", async () => {
        const { ref, click, active } = await setup(letters(5, 3))
        click(1, 1)
        act(() =>
            ref.current.setSelection([{ start: { row: 0, col: 0 }, end: { row: 2, col: 2 } }]),
        )
        expect(active()).toEqual([1, 1])
        act(() =>
            ref.current.setSelection([{ start: { row: 3, col: 0 }, end: { row: 4, col: 0 } }]),
        )
        expect(active()).toEqual([3, 0])
        act(() => ref.current.setSelection([]))
        expect(active()).toBeNull()
    })

    it("reads loaded values with local edits applied", async () => {
        const { ref, click, editor } = await setup([[1, null]])
        expect(ref.current.getCellValue(0, 1)).toBeNull()
        expect(ref.current.getCellValue(5, 0)).toBeUndefined()
        expect(ref.current.getCellValue(0, 9)).toBeUndefined()
        click(0, 0)
        key("F2")
        fireEvent.change(editor(), { target: { value: "x" } })
        fireEvent.keyDown(editor(), { key: "Enter" })
        expect(ref.current.getCellValue(0, 0)).toBe("x")
    })

    it("returns undefined for rows that are not loaded", async () => {
        const { ref } = await setup(letters(1000, 1))
        expect(ref.current.getCellValue(900, 0)).toBeUndefined()
    })
})

describe("spreadsheet keys", () => {
    const sparse: CellValue[][] = [
        ["a", "b", null],
        ["a", null, null],
        ["a", null, "c"],
        [null, "b", null],
        ["a", null, null],
    ]

    it("moves to the edge of the data with Ctrl+arrow", async () => {
        const { click, active } = await setup(sparse, { readOnly: true })
        click(0, 0)
        key("ArrowDown", { ctrlKey: true })
        expect(active()).toEqual([2, 0])
        key("ArrowDown", { ctrlKey: true })
        expect(active()).toEqual([4, 0])
        key("ArrowRight", { ctrlKey: true })
        expect(active()).toEqual([4, 2])
        key("ArrowUp", { ctrlKey: true })
        expect(active()).toEqual([2, 2])
        key("ArrowLeft", { ctrlKey: true })
        expect(active()).toEqual([2, 0])
    })

    it("extends to the edge with Ctrl+Shift+arrow", async () => {
        const { click, active, selection } = await setup(sparse)
        click(0, 0)
        key("ArrowDown", { ctrlKey: true, shiftKey: true })
        key("ArrowRight", { ctrlKey: true, shiftKey: true })
        expect(selection()).toEqual([[0, 0, 2, 1]])
        expect(active()).toEqual([0, 0])
    })

    it("goes to the last row when the rows in between are not loaded", async () => {
        const { click, active } = await setup(letters(1000, 1))
        click(0, 0)
        key("ArrowDown", { ctrlKey: true })
        expect(active()).toEqual([999, 0])
    })

    it("selects whole columns with Ctrl+Space and whole rows with Shift+Space", async () => {
        const { click, active, selection, editor } = await setup(letters(4, 3))
        click(1, 1)
        key("ArrowRight", { shiftKey: true })
        key(" ", { ctrlKey: true })
        expect(selection()).toEqual([[0, 1, 3, 2]])
        expect(active()).toEqual([1, 1])
        click(2, 1)
        key(" ", { shiftKey: true })
        expect(selection()).toEqual([[2, 0, 2, 2]])
        expect(editor()).toBeNull()
    })

    it("fills from the first row / column with Ctrl+D and Ctrl+R as one undo step", async () => {
        const { click, values } = await setup(letters(3, 3))
        click(0, 0)
        click(2, 1, { shiftKey: true })
        key("d", { ctrlKey: true })
        expect(values()).toEqual([
            ["0-0", "0-1", "0-2"],
            ["0-0", "0-1", "1-2"],
            ["0-0", "0-1", "2-2"],
        ])
        key("z", { ctrlKey: true })
        expect(values()).toEqual(letters(3, 3))
        // 1 セルだけなら左隣の値を入れる。
        click(1, 2)
        key("r", { ctrlKey: true })
        expect(values()[1]).toEqual(["1-0", "1-1", "1-1"])
    })

    it("does not fill in readOnly or from outside the sheet", async () => {
        const { click, ref } = await setup(letters(2, 2))
        click(0, 0)
        key("d", { ctrlKey: true })
        key("r", { ctrlKey: true })
        expect(ref.current.getLocalEdits()).toEqual([])
    })

    it("fetches the source row of Ctrl+D when it is not loaded", async () => {
        const { ref } = await setup(letters(1000, 1))
        act(() =>
            ref.current.setSelection([{ start: { row: 800, col: 0 }, end: { row: 802, col: 0 } }]),
        )
        key("d", { ctrlKey: true })
        await waitFor(() => expect(ref.current.getCellValue(801, 0)).toBe("800-0"))
        expect(ref.current.getCellValue(802, 0)).toBe("800-0")
        expect(ref.current.getCellValue(800, 0)).toBeUndefined()
    })

    it("puts the typed value into every selected cell with Ctrl+Enter", async () => {
        const columns: Column[] = [{ name: "A" }, { name: "N", type: "number" }]
        const { click, values, editor, selection, active, ref } = await setup(
            [
                ["a", 1],
                ["b", 2],
            ],
            { columns },
        )
        click(0, 0)
        click(1, 1, { shiftKey: true })
        key("7")
        fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true })
        expect(values()).toEqual([
            ["7", 7],
            ["7", 7],
        ])
        expect(editor()).toBeNull()
        expect(selection()).toEqual([[0, 0, 1, 1]])
        expect(active()).toEqual([0, 0])
        act(() => ref.current.undo())
        expect(ref.current.getLocalEdits()).toEqual([])
    })

    it("validates every cell of Ctrl+Enter and applies nothing when one is rejected", async () => {
        const notify = vi.fn(() => "id")
        const columns: Column[] = [
            { name: "A", validate: (_, { row }) => (row === 1 ? "locked" : true) },
        ]
        const { click, editor, ref } = await setup([["a"], ["b"]], {
            columns,
            platform: { notify },
        })
        click(0, 0)
        click(1, 0, { shiftKey: true })
        key("x")
        fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true })
        expect(notify).toHaveBeenCalledWith("error", "locked")
        expect(editor().value).toBe("x")
        expect(ref.current.getLocalEdits()).toEqual([])
    })

    it("starts editing with today's date on Ctrl+;", async () => {
        const columns: Column[] = [
            { name: "D", type: "date" },
            { name: "N", type: "number" },
        ]
        const { click, editor } = await setup([["2020-01-01", 1]], { columns })
        const now = new Date()
        click(0, 1)
        key(";", { ctrlKey: true })
        expect(editor()).toBeNull()
        click(0, 0)
        key(";", { ctrlKey: true })
        const [y, m, d] = editor().value.split("-").map(Number)
        expect([y, m, d]).toEqual([now.getFullYear(), now.getMonth() + 1, now.getDate()])
    })

    it("walks inside the selected range with Enter and Tab", async () => {
        const onAppendRow = vi.fn()
        const { click, active, selection, editor } = await setup(letters(3, 3), { onAppendRow })
        click(1, 1)
        click(2, 2, { shiftKey: true })
        const path: unknown[] = []
        for (const k of ["Enter", "Enter", "Tab", "Tab"]) {
            key(k)
            path.push(active())
        }
        expect(path).toEqual([
            [2, 1],
            [1, 2],
            [2, 1],
            [2, 2],
        ])
        // 編集を確定しても範囲の中に留まる。最終行の Enter でも行は足さない。
        key("x")
        fireEvent.keyDown(editor(), { key: "Enter" })
        expect(active()).toEqual([1, 1])
        expect(selection()).toEqual([[1, 1, 2, 2]])
        expect(onAppendRow).not.toHaveBeenCalled()
        key("Enter", { shiftKey: true })
        expect(active()).toEqual([2, 2])
    })

    it("goes up with Shift+Enter", async () => {
        const { click, active } = await setup(letters(3, 1))
        click(2, 0)
        key("Enter", { shiftKey: true })
        expect(active()).toEqual([1, 0])
    })
})

describe("series autofill", () => {
    const drag = (container: HTMLElement, to: HTMLElement, init: object = {}) => {
        fireEvent.mouseDown(container.querySelector(".vox-fill-handle") as HTMLElement)
        fireEvent.mouseEnter(to)
        fireEvent.mouseUp(window, init)
    }
    const columns: Column[] = [
        { name: "N", type: "number" },
        { name: "D", type: "date" },
        { name: "S" },
    ]
    const data: CellValue[][] = [
        [null, null, null],
        [null, null, null],
        [1, "2026-01-01", "a"],
        [2, "2026-01-02", "b"],
        [null, null, null],
        [null, null, null],
        [null, null, null],
    ]

    it("continues numbers and dates and repeats text, downwards", async () => {
        const { container, click, at, values } = await setup(data, { columns })
        click(2, 0)
        click(3, 2, { shiftKey: true })
        drag(container, at(6, 2))
        expect(values().slice(4)).toEqual([
            [3, "2026-01-03", "a"],
            [4, "2026-01-04", "b"],
            [5, "2026-01-05", "a"],
        ])
    })

    it("continues backwards when filling up", async () => {
        const { container, click, at, values } = await setup(data, { columns })
        click(2, 0)
        click(3, 2, { shiftKey: true })
        drag(container, at(0, 1))
        expect(values().slice(0, 2)).toEqual([
            [-1, "2025-12-30", "a"],
            [0, "2025-12-31", "b"],
        ])
    })

    it("copies while Ctrl is held and reports it", async () => {
        const onAutoFill = vi.fn()
        const { container, click, at, values } = await setup(data, { columns, onAutoFill })
        click(2, 0)
        click(3, 0, { shiftKey: true })
        drag(container, at(5, 0), { ctrlKey: true })
        expect(values().map((r) => r[0])).toEqual([null, null, 1, 2, 1, 2, null])
        expect(onAutoFill.mock.calls[0]![0]).toMatchObject({ direction: "down", copy: true })
    })

    it("continues sideways only across columns of the same type", async () => {
        const numbers: Column[] = [
            { name: "A", type: "number" },
            { name: "B", type: "number" },
            { name: "C", type: "number" },
            { name: "D" },
        ]
        const first = await setup([[1, 2, null, null]], { columns: numbers })
        first.click(0, 0)
        first.click(0, 1, { shiftKey: true })
        drag(first.container, first.at(0, 2))
        expect(first.values()).toEqual([[1, 2, 3, null]])
        act(() => first.ref.current.undo())
        first.click(0, 0)
        first.click(0, 1, { shiftKey: true })
        drag(first.container, first.at(0, 3))
        expect(first.values()).toEqual([[1, 2, 1, 2]])
    })
})

describe("column header menu", () => {
    const header = (index: number) => screen.getAllByRole("columnheader")[index] as HTMLElement
    const rightClick = (el: HTMLElement) => {
        fireEvent.mouseDown(el, { button: 2 })
        fireEvent.contextMenu(el)
    }
    const items = () => screen.getAllByRole("menuitem").map((el) => el.textContent)

    it("offers the actions whose callbacks are given", async () => {
        const onInsertColumn = vi.fn()
        const onSortChange = vi.fn()
        const onFilterButtonClick = vi.fn()
        const props = {
            onInsertColumn,
            onSortChange,
            onFilterButtonClick,
            onDeleteColumns: vi.fn(),
        }
        await setup(letters(2, 3), { ...props, onHideColumns: vi.fn() })
        rightClick(header(1))
        expect(items()).toEqual([
            "Sort ascending",
            "Sort descending",
            "Clear sort",
            "Filter…",
            "Insert column left",
            "Insert column right",
            "Delete columns",
            "Hide columns",
        ])
        fireEvent.click(screen.getByText("Insert column right"))
        expect(onInsertColumn).toHaveBeenCalledWith(1, "right")
        rightClick(header(1))
        fireEvent.click(screen.getByText("Sort descending"))
        expect(onSortChange).toHaveBeenCalledWith([{ column: "C1", direction: "desc" }])
        rightClick(header(1))
        fireEvent.click(screen.getByText("Filter…"))
        expect(onFilterButtonClick.mock.calls[0]![0]).toBe(1)
    })

    it("acts on all selected columns, but only the clicked one outside the selection", async () => {
        const onHideColumns = vi.fn()
        await setup(letters(2, 4), { onHideColumns })
        fireEvent.mouseDown(header(0))
        fireEvent.mouseUp(window)
        fireEvent.mouseDown(header(1), { shiftKey: true })
        fireEvent.mouseUp(window)
        rightClick(header(1))
        fireEvent.click(screen.getByText("Hide columns"))
        expect(onHideColumns).toHaveBeenLastCalledWith([0, 1])
        rightClick(header(3))
        fireEvent.click(screen.getByText("Hide columns"))
        expect(onHideColumns).toHaveBeenLastCalledWith([3])
    })

    it("hides insert and delete in readOnly", async () => {
        const props = { onInsertColumn: vi.fn(), onDeleteColumns: vi.fn(), onHideColumns: vi.fn() }
        await setup(letters(2, 2), { ...props, readOnly: true })
        rightClick(header(0))
        expect(items()).toEqual(["Hide columns"])
    })

    it("leaves the browser menu alone when there is nothing to offer", async () => {
        await setup(letters(2, 2))
        // fireEvent は preventDefault されなければ true を返す。
        expect(fireEvent.contextMenu(header(0))).toBe(true)
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("keeps the selected range when a cell inside it is right-clicked", async () => {
        const { click, at, selection } = await setup(letters(3, 3))
        click(0, 0)
        click(1, 1, { shiftKey: true })
        rightClick(at(1, 0))
        expect(selection()).toEqual([[0, 0, 1, 1]])
        rightClick(at(2, 2))
        expect(selection()).toEqual([[2, 2, 2, 2]])
    })
})

describe("column dragging", () => {
    // jsdom では見出しの左端が 0。既定の列幅は 120px。
    const start = (index: number, x: number) =>
        fireEvent.pointerDown(document.querySelectorAll(".vox-header-label")[index]!, {
            clientX: x,
            button: 0,
        })

    it("marks the target and moves on release", async () => {
        const onColumnReorder = vi.fn()
        const { container } = await setup(letters(1, 3), { onColumnReorder })
        start(0, 60)
        fireEvent.pointerMove(window, { clientX: 300 })
        expect(container.querySelectorAll(".vox-header-cell--dragging").length).toBe(1)
        expect(screen.getAllByRole("columnheader")[2]).toHaveClass("vox-header-cell--drop-after")
        fireEvent.pointerUp(window, { clientX: 300 })
        expect(onColumnReorder.mock.calls).toEqual([[0, 2]])
        expect(container.querySelector(".vox-header-cell--dragging")).toBeNull()
    })

    it("ignores a click with a tiny move, Escape and pointercancel", async () => {
        const onColumnReorder = vi.fn()
        await setup(letters(1, 3), { onColumnReorder })
        start(0, 119)
        fireEvent.pointerMove(window, { clientX: 122 })
        fireEvent.pointerUp(window, { clientX: 122 })
        start(0, 60)
        fireEvent.pointerMove(window, { clientX: 300 })
        fireEvent.keyDown(window, { key: "Escape" })
        fireEvent.pointerUp(window, { clientX: 300 })
        start(0, 60)
        fireEvent.pointerMove(window, { clientX: 300 })
        fireEvent.pointerCancel(window)
        fireEvent.pointerUp(window, { clientX: 300 })
        expect(onColumnReorder).not.toHaveBeenCalled()
    })
})

describe("display options", () => {
    it("shows column letters", async () => {
        const { container } = await setup(letters(1, 3), { showColumnLetters: true })
        const shown = Array.from(container.querySelectorAll(".vox-column-letter"))
        expect(shown.map((el) => el.textContent)).toEqual(["A", "B", "C"])
    })

    it("marks the edge of the frozen columns", async () => {
        const { at } = await setup(letters(1, 3), { frozenColumns: 2 })
        expect(at(0, 0)).not.toHaveClass("vox-cell--frozen-last")
        expect(at(0, 1)).toHaveClass("vox-cell--frozen-last")
    })

    it("scales rows, columns and fonts, and reports widths at 100%", async () => {
        const onColumnResize = vi.fn()
        const { container, at } = await setup(letters(3, 1), { zoom: 2, onColumnResize })
        expect(at(1, 0).style.width).toBe("240px")
        expect(at(1, 0).style.height).toBe("56px")
        expect(grid().style.getPropertyValue("--vox-font-size")).toBe("26px")
        fireEvent.mouseDown(container.querySelector(".vox-resize-handle")!, { clientX: 0 })
        fireEvent.mouseMove(window, { clientX: 40 })
        fireEvent.mouseUp(window)
        expect(onColumnResize).toHaveBeenLastCalledWith(0, 140)
        expect(at(1, 0).style.width).toBe("280px")
    })

    it("keeps the top row in view when the zoom changes", async () => {
        const { container, rerender } = await setup(letters(1000, 1))
        const props = {
            columns: cols("C0"),
            totalRows: 1000,
            fetchRows: fromData(letters(1000, 1)),
        }
        const body = container.querySelector(".vox-body") as HTMLElement
        body.scrollTop = 2800
        fireEvent.scroll(body)
        rerender(<VoxSheet {...props} zoom={0.5} />)
        expect(body.scrollTop).toBe(1400)
    })

    it("asks for a new zoom on Ctrl+wheel within the limits", async () => {
        const seen: number[] = []
        const Host = () => {
            const [zoom, setZoom] = useState(1.9)
            return (
                <VoxSheet
                    columns={cols("A")}
                    totalRows={1}
                    fetchRows={fromData([["a"]])}
                    zoom={zoom}
                    onZoomChange={(next) => {
                        seen.push(next)
                        setZoom(next)
                    }}
                />
            )
        }
        render(<Host />)
        const wheel = (deltaY: number, ctrlKey = true) =>
            fireEvent.wheel(grid(), { deltaY, ctrlKey })
        wheel(-100, false)
        expect(seen).toEqual([])
        // false = ブラウザ自体の拡大縮小を止めた。
        expect(wheel(-100)).toBe(false)
        wheel(-100)
        wheel(100)
        // 小さな量（タッチパッド）はたまってから 1 段動く。
        wheel(20)
        wheel(20)
        wheel(20)
        expect(seen).toEqual([2, 1.9, 1.8])
    })

    it("edits wrapped text in a multi-line editor and keeps line breaks", async () => {
        const { at, click, editor, ref } = await setup([["a\nb"]], {
            columns: [{ name: "A", wrap: true }],
        })
        expect(at(0, 0)).toHaveClass("vox-cell--wrap")
        click(0, 0)
        key("F2")
        const el = editor() as HTMLTextAreaElement
        expect(el.value).toBe("a\nb")
        el.setSelectionRange(3, 3)
        fireEvent.keyDown(el, { key: "Enter", altKey: true })
        expect(editor().value).toBe("a\nb\n")
        fireEvent.keyDown(el, { key: "Enter" })
        expect(ref.current.getCellValue(0, 0)).toBe("a\nb\n")
    })
})
