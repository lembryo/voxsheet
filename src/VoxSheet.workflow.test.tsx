import { afterEach, describe, expect, it, vi } from "vitest"
import { createRef, useState } from "react"
import { renderToString } from "react-dom/server"
import { hydrateRoot } from "react-dom/client"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { VoxSheet } from "./VoxSheet"
import type { CellValue, Column, FetchRowsFn, VoxSheetHandle, VoxSheetProps } from "./types"

// 実際の使い方の中で、入力した値や選択が失われないことを確かめるテスト。

const fromData =
    (data: CellValue[][]): FetchRowsFn =>
    async ({ offset, limit }) => {
        const slice = data.slice(offset, offset + limit)
        return { data: slice, ids: [], ordinals: [], total: data.length }
    }
const letters = (rows: number, columns: number): CellValue[][] =>
    Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => `${r}-${c}`))
const cols = (...names: string[]): Column[] => names.map((name) => ({ name }))
const key = (k: string, init: object = {}, target: Element = screen.getByRole("grid")) =>
    fireEvent.keyDown(target, { key: k, ...init })

const setup = async (data: CellValue[][], props: Partial<VoxSheetProps> = {}) => {
    const ref = createRef<VoxSheetHandle>()
    const notify = vi.fn((_kind: string, _message: string) => "id")
    const writeText = vi.fn(async (_text: string) => {})
    const fetchRows = fromData(data)
    const element = (more: Partial<VoxSheetProps> = {}) => (
        <VoxSheet
            ref={ref}
            columns={cols(...data[0]!.map((_, i) => `C${i}`))}
            totalRows={data.length}
            fetchRows={fetchRows}
            platform={{ notify, clipboard: { writeText } }}
            {...props}
            {...more}
        />
    )
    const view = render(element())
    await waitFor(() => expect(ref.current?.getCellValue(0, 0)).not.toBeUndefined())
    const all = (selector: string) =>
        Array.from(view.container.querySelectorAll<HTMLElement>(selector))
    const cell = (row: number, col: number) =>
        all(".vox-row")[row]!.querySelectorAll<HTMLElement>(".vox-cell")[col]!
    const editor = () => view.container.querySelector<HTMLInputElement>(".vox-cell-input")
    const click = (row: number, col: number, init: object = {}) => {
        fireEvent.mouseDown(cell(row, col), init)
        fireEvent.mouseUp(window)
    }
    const type = (value: string) => fireEvent.change(editor()!, { target: { value } })
    return {
        ...view,
        ref: ref as { current: VoxSheetHandle },
        update: (more: Partial<VoxSheetProps>) => view.rerender(element(more)),
        messages: () => notify.mock.calls.filter(([, text]) => text).map(([, text]) => text),
        writeText,
        all,
        cell,
        editor,
        click,
        type,
    }
}
type View = Awaited<ReturnType<typeof setup>>
const selection = ({ ref }: View) =>
    ref.current.getSelection().map((s) => [s.start.row, s.start.col, s.end.row, s.end.col])

afterEach(() => vi.useRealTimers())

describe("editing", () => {
    it("keeps the text when the editor is double-clicked", async () => {
        const view = await setup(letters(3, 2))
        fireEvent.doubleClick(view.cell(0, 0))
        view.type("typed")
        fireEvent.doubleClick(view.editor()!)
        expect(view.editor()!.value).toBe("typed")
    })

    it("keeps a rejected value when another cell is double-clicked", async () => {
        const columns: Column[] = [{ name: "A", validate: () => "no" }, { name: "B" }]
        const view = await setup(letters(3, 2), { columns })
        fireEvent.doubleClick(view.cell(0, 0))
        view.type("typed")
        fireEvent.mouseDown(view.cell(1, 1))
        fireEvent.doubleClick(view.cell(1, 1))
        expect(view.editor()!.value).toBe("typed")
        expect(view.cell(0, 0).contains(view.editor())).toBe(true)
    })

    it("stays open when only the window loses focus", async () => {
        const onColumnRename = vi.fn()
        const view = await setup(letters(3, 2), { onColumnRename })
        fireEvent.doubleClick(view.cell(0, 0))
        view.type("typed")
        // 別のウィンドウへ移ると、フォーカスの位置は変わらないまま blur だけが届く。
        fireEvent.blur(view.editor()!)
        expect(view.editor()!.value).toBe("typed")
        act(() => view.editor()!.blur())
        expect(view.editor()).toBeNull()
        expect(view.ref.current.getCellValue(0, 0)).toBe("typed")

        act(() => view.ref.current.startHeaderEdit(0))
        view.type("New")
        fireEvent.blur(view.editor()!)
        expect(onColumnRename).not.toHaveBeenCalled()
        act(() => view.editor()!.blur())
        expect(onColumnRename.mock.calls).toEqual([[0, "New"]])
    })

    it("closes when its row disappears, without writing to it", async () => {
        const onCellChange = vi.fn()
        const data = letters(5, 1)
        const view = await setup(data, { onCellChange })
        fireEvent.doubleClick(view.cell(4, 0))
        view.type("typed")
        data.length = 2
        act(() => view.ref.current.invalidate())
        await waitFor(() => expect(view.ref.current.isEditing()).toBe(false))
        act(() => void view.ref.current.commitEdit())
        expect(onCellChange).not.toHaveBeenCalled()
        expect(document.activeElement?.className).toContain("vox-ime-proxy")
    })

    it("keeps the dropdown open when the choice is rejected", async () => {
        const options = [{ value: "a" }, { value: "b" }]
        const columns: Column[] = [{ name: "A", type: "select", options, validate: () => "no" }]
        const view = await setup([["a"]], { columns })
        fireEvent.doubleClick(view.cell(0, 0))
        view.type("b")
        expect(view.editor()!.value).toBe("b")
        expect(document.activeElement).toBe(view.editor())
        expect(view.messages()).toEqual(["no"])
    })

    it("edits a value with line breaks in a multi-line editor", async () => {
        const view = await setup([["one\ntwo", "one"]])
        fireEvent.doubleClick(view.cell(0, 0))
        expect(view.editor()!.tagName).toBe("TEXTAREA")
        expect(view.editor()!.value).toBe("one\ntwo")
        key("Escape", {}, view.editor()!)
        fireEvent.doubleClick(view.cell(0, 1))
        expect(view.editor()!.tagName).toBe("INPUT")
    })

    it("leaves the browser menu inside the editor", async () => {
        const view = await setup(letters(2, 1))
        fireEvent.doubleClick(view.cell(0, 0))
        expect(fireEvent.contextMenu(view.editor()!)).toBe(true)
        expect(view.editor()).not.toBeNull()
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("ignores keys of an IME composition, also the late Enter of Safari", async () => {
        const onColumnRename = vi.fn()
        const view = await setup(letters(3, 1), { onColumnRename })
        fireEvent.doubleClick(view.cell(0, 0))
        key("Enter", { isComposing: true }, view.editor()!)
        key("Enter", { keyCode: 229 }, view.editor()!)
        expect(view.editor()).not.toBeNull()
        key("Escape", {}, view.editor()!)

        act(() => view.ref.current.startHeaderEdit(0))
        view.type("名前")
        key("Enter", { isComposing: true }, view.editor()!)
        key("Escape", { keyCode: 229 }, view.editor()!)
        expect(view.editor()).not.toBeNull()
        key("Enter", {}, view.editor()!)
        expect(onColumnRename.mock.calls).toEqual([[0, "名前"]])
        expect(document.activeElement?.className).toContain("vox-ime-proxy")
    })

    it("starts editing with the text of an IME composition", async () => {
        const view = await setup(letters(2, 1))
        view.click(1, 0)
        const proxy = view.container.querySelector<HTMLTextAreaElement>(".vox-ime-proxy")!
        fireEvent.compositionStart(proxy)
        proxy.value = "日本"
        fireEvent.compositionEnd(proxy)
        expect(view.editor()!.value).toBe("日本")
        expect(proxy.value).toBe("")
    })

    it("follows the header being renamed by name, and closes when it is gone", async () => {
        const onColumnRename = vi.fn()
        const view = await setup(letters(2, 3), { onColumnRename })
        act(() => view.ref.current.startHeaderEdit(1))
        view.type("New")
        view.update({ columns: cols("X", "C0", "C1", "C2") })
        expect(view.all(".vox-header-cell")[2]!.contains(view.editor())).toBe(true)
        view.update({ columns: cols("X", "C0", "C2") })
        expect(view.editor()).toBeNull()
        expect(onColumnRename).not.toHaveBeenCalled()
    })

    it("does not turn empty cells into edits with Delete", async () => {
        const view = await setup([[null, "", "x"]])
        view.click(0, 0)
        view.click(0, 2, { shiftKey: true })
        key("Delete")
        expect(view.ref.current.getLocalEdits()).toEqual([
            { row: 0, col: 2, oldValue: "x", newValue: "" },
        ])
    })

    it("keeps epoch dates as numbers when they are pasted or edited", async () => {
        const ms = (day: number) => new Date(2024, 0, day).getTime()
        const view = await setup([[ms(1)], [ms(2)]], { columns: [{ name: "D", type: "date" }] })
        view.click(0, 0)
        key("c", { ctrlKey: true })
        expect(view.writeText).toHaveBeenCalledWith("2024-01-01")
        view.click(1, 0)
        fireEvent.paste(screen.getByRole("grid"), {
            clipboardData: { getData: () => "2024-01-01" },
        })
        await waitFor(() => expect(view.ref.current.getCellValue(1, 0)).toBe(ms(1)))
        fireEvent.doubleClick(view.cell(0, 0))
        view.type("2024-01-05")
        key("Enter", {}, view.editor()!)
        expect(view.ref.current.getCellValue(0, 0)).toBe(ms(5))
    })
})

describe("Enter on the last row", () => {
    const Host = ({ apply, rows }: { apply: Promise<void>; rows: CellValue[][] }) => {
        const [data, setData] = useState(rows)
        return (
            <VoxSheet
                columns={cols("A")}
                totalRows={data.length}
                queryKey={data.length}
                fetchRows={fromData(data)}
                onAppendRow={async () => {
                    await apply
                    setData((prev) => [...prev, [null]])
                }}
            />
        )
    }

    it("adds a row after an edit and puts what was typed meanwhile there", async () => {
        let finish = () => {}
        const apply = new Promise<void>((resolve) => (finish = resolve))
        const { container } = render(<Host apply={apply} rows={[["a"]]} />)
        await waitFor(() => expect(container.querySelector(".vox-cell")!.textContent).toBe("a"))
        const editor = () => container.querySelector<HTMLInputElement>(".vox-cell-input")
        fireEvent.doubleClick(container.querySelector(".vox-cell")!)
        fireEvent.change(editor()!, { target: { value: "edited" } })
        key("Enter", {}, editor()!)
        key("x")
        key("y")
        expect(editor()).toBeNull()
        expect(container.querySelector(".vox-cell")!.textContent).toBe("edited")
        await act(async () => finish())
        await waitFor(() => expect(editor()?.value).toBe("xy"))
        expect(container.querySelectorAll(".vox-row")[1]!.contains(editor())).toBe(true)
    })

    it("puts the typed text back where it was when no row could be added", async () => {
        const onError = vi.fn()
        const onAppendRow = async () => Promise.reject(new Error("no"))
        const view = await setup(letters(1, 1), { onAppendRow, onError })
        view.click(0, 0)
        key("Enter")
        key("z")
        await waitFor(() => expect(view.editor()?.value).toBe("z"))
        expect(onError.mock.calls[0]![1]).toEqual({ phase: "commit" })
    })
})

describe("copy, cut and export", () => {
    it("refuses to cut ranges that cannot be copied together", async () => {
        const view = await setup(letters(4, 3))
        view.click(0, 0)
        view.click(2, 2, { ctrlKey: true })
        key("x", { ctrlKey: true })
        expect(view.messages()).toEqual(["Only one range can be cut at a time"])
        expect(view.writeText).not.toHaveBeenCalled()
        expect(view.ref.current.getLocalEdits()).toEqual([])
    })

    it("cuts several ranges that make one table", async () => {
        const view = await setup(letters(4, 3))
        view.click(0, 0)
        view.click(0, 2, { ctrlKey: true })
        key("x", { ctrlKey: true })
        await waitFor(() => expect(view.ref.current.getLocalEdits().length).toBe(2))
        expect(view.writeText).toHaveBeenCalledWith("0-0\t0-2")
    })

    it("does not copy or cut when the server returns fewer rows than it said", async () => {
        const fetchRows: FetchRowsFn = async ({ offset, limit }) => ({
            data: letters(200, 1).slice(offset, offset + limit),
            ids: [],
            ordinals: [],
            total: 1000,
        })
        const view = await setup(letters(200, 1), { fetchRows })
        act(() =>
            view.ref.current.setSelection([
                { start: { row: 0, col: 0 }, end: { row: 499, col: 0 } },
            ]),
        )
        key("x", { ctrlKey: true })
        await waitFor(() =>
            expect(view.messages()).toContain(
                "The rows changed while waiting, so nothing was done",
            ),
        )
        expect(view.writeText).not.toHaveBeenCalled()
        expect(view.ref.current.getLocalEdits()).toEqual([])
    })

    it("adds column names to the CSV only for whole columns, and reports a failure", async () => {
        const saveFile = vi.fn(async (_file: { data: string | Blob }) => {})
        const notify = vi.fn((_kind: string, _message: string) => "id")
        const view = await setup(letters(2, 2), { platform: { saveFile, notify } })
        const exportCsv = () => {
            fireEvent.contextMenu(view.cell(0, 0))
            fireEvent.click(screen.getByText("Export selection as CSV"))
        }
        view.click(0, 0)
        exportCsv()
        await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1))
        expect(saveFile.mock.calls[0]![0].data).toBe("\uFEFF0-0")
        key("a", { ctrlKey: true })
        exportCsv()
        await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(2))
        expect(saveFile.mock.calls[1]![0].data).toBe("\uFEFFC0,C1\n0-0,0-1\n1-0,1-1")
        saveFile.mockRejectedValueOnce(new Error("disk"))
        exportCsv()
        await waitFor(() => expect(notify).toHaveBeenCalledWith("error", "Could not save the file"))
    })

    it("reports a paste from the menu that could not read the clipboard", async () => {
        const notify = vi.fn((_kind: string, _message: string) => "id")
        const onError = vi.fn()
        const readText = async () => Promise.reject(new Error("denied"))
        const platform = { notify, clipboard: { readText } }
        const view = await setup(letters(2, 1), { platform, onError })
        view.click(0, 0)
        fireEvent.contextMenu(view.cell(0, 0))
        fireEvent.click(screen.getByText("Paste"))
        await waitFor(() => expect(notify).toHaveBeenCalledWith("error", "Could not paste"))
        expect(onError.mock.calls[0]![1]).toEqual({ phase: "clipboard" })
    })

    it("repeats the pasted cells to fill a selection of a matching size", async () => {
        const view = await setup(letters(4, 2))
        view.click(0, 0)
        view.click(3, 1, { shiftKey: true })
        fireEvent.paste(screen.getByRole("grid"), { clipboardData: { getData: () => "a\nb" } })
        await waitFor(() => expect(view.ref.current.getCellValue(3, 1)).toBe("b"))
        expect([0, 1, 2, 3].map((r) => view.ref.current.getCellValue(r, 0))).toEqual([
            "a",
            "b",
            "a",
            "b",
        ])
    })
})

describe("selection and keys", () => {
    it("removes a range with Ctrl+click, and counts overlapping cells once", async () => {
        const onSelectionStats = vi.fn()
        const view = await setup([[1], [2], [3]], {
            columns: [{ name: "N", type: "number" }],
            onSelectionStats,
        })
        view.click(0, 0)
        view.click(2, 0, { ctrlKey: true })
        expect(selection(view).length).toBe(2)
        view.click(2, 0, { ctrlKey: true })
        expect(selection(view)).toEqual([[0, 0, 0, 0]])
        expect(view.ref.current.getActiveCell()).toEqual({ row: 0, col: 0 })
        // 最後の 1 つは外れない。
        view.click(0, 0, { ctrlKey: true })
        expect(selection(view)).toEqual([[0, 0, 0, 0]])

        view.click(2, 0, { shiftKey: true })
        view.click(1, 0, { ctrlKey: true })
        expect(onSelectionStats).toHaveBeenLastCalledWith(
            expect.objectContaining({ count: 3, sum: 6, average: 2 }),
        )
    })

    it("hands the focus from a header button to the grid, except for modifier keys", async () => {
        const onSortChange = vi.fn()
        const view = await setup(letters(3, 1), { onSortChange })
        view.click(0, 0)
        const button = screen.getByRole("button", { name: "Sort C0" })
        button.focus()
        key("Shift", {}, button)
        expect(document.activeElement).toBe(button)
        key("ArrowDown", {}, button)
        expect(view.ref.current.getActiveCell()).toEqual({ row: 1, col: 0 })
        expect(document.activeElement?.className).toContain("vox-ime-proxy")
    })

    it("opens the menu of the active cell from the keyboard", async () => {
        const view = await setup(letters(3, 2))
        view.click(1, 1)
        const proxy = view.container.querySelector(".vox-ime-proxy")!
        expect(fireEvent.contextMenu(proxy)).toBe(false)
        expect(screen.getByRole("menu")).toBeTruthy()
        expect(selection(view)).toEqual([[1, 1, 1, 1]])
    })

    it("closes the menu when a header button is pressed", async () => {
        const view = await setup(letters(3, 1), { onSortChange: vi.fn() })
        fireEvent.contextMenu(view.cell(0, 0))
        fireEvent.mouseDown(screen.getByRole("button", { name: "Sort C0" }))
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("inserts rows outside the selected range", async () => {
        const onInsertRow = vi.fn()
        const view = await setup(letters(6, 1), { onInsertRow })
        view.click(4, 0)
        view.click(1, 0, { shiftKey: true })
        for (const label of ["Insert row above", "Insert row below"]) {
            fireEvent.contextMenu(view.cell(2, 0))
            fireEvent.click(screen.getByText(label))
        }
        expect(onInsertRow.mock.calls).toEqual([
            [1, "above"],
            [4, "below"],
        ])
    })

    it("cancels an autofill drag with Escape", async () => {
        const onCutCancel = vi.fn()
        const cutRange = { start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }
        const view = await setup(letters(4, 1), { cutRange, onCutCancel })
        view.click(0, 0)
        fireEvent.mouseDown(view.container.querySelector(".vox-fill-handle")!)
        fireEvent.mouseEnter(view.cell(2, 0))
        key("Escape")
        fireEvent.mouseUp(window)
        expect(view.ref.current.getLocalEdits()).toEqual([])
        expect(onCutCancel).not.toHaveBeenCalled()
    })

    it("moves the IME proxy with the frozen columns", async () => {
        const view = await setup(letters(3, 4), { frozenColumns: 1 })
        const body = view.container.querySelector<HTMLElement>(".vox-body")!
        const proxy = view.container.querySelector<HTMLElement>(".vox-ime-proxy")!
        view.click(0, 0)
        body.scrollLeft = 200
        fireEvent.scroll(body)
        expect(proxy.style.transform).toBe("translateX(200px)")
        view.click(0, 2)
        expect(proxy.style.transform).toBe("")
    })
})

describe("scrolling at the edge while dragging", () => {
    const withBox = async () => {
        const view = await setup(letters(60, 12))
        const body = view.container.querySelector<HTMLElement>(".vox-body")!
        body.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300)
        return { ...view, body }
    }
    const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)))

    it("keeps going while the pointer rests, and stops on release", async () => {
        const view = await withBox()
        fireEvent.mouseDown(view.cell(2, 0), { clientX: 100, clientY: 70 })
        fireEvent.mouseMove(window, { clientX: 100, clientY: 299 })
        const first = view.body.scrollTop
        expect(first).toBeGreaterThan(0)
        await wait(150)
        const later = view.body.scrollTop
        expect(later).toBeGreaterThan(first)
        expect(selection(view)[0]![2]).toBeGreaterThan(9)
        fireEvent.mouseUp(window)
        await wait(100)
        expect(view.body.scrollTop - later).toBeLessThanOrEqual(12)
        const stopped = view.body.scrollTop
        await wait(100)
        expect(view.body.scrollTop).toBe(stopped)
    })

    it("scrolls sideways while selecting columns", async () => {
        const view = await withBox()
        const header = view.all(".vox-header-cell")[0]!
        fireEvent.mouseDown(header, { clientX: 100, clientY: 5 })
        fireEvent.mouseMove(window, { clientX: 399, clientY: 5 })
        await wait(100)
        expect(view.body.scrollLeft).toBeGreaterThan(20)
        expect(view.body.scrollTop).toBe(0)
        expect(view.ref.current.getSelection()[0]).toMatchObject({ kind: "columns" })
        fireEvent.mouseUp(window)
    })
})

describe("refreshing", () => {
    it("reads the new data when invalidate is called together with the update", async () => {
        const ref = createRef<VoxSheetHandle>()
        const Host = () => {
            const [data, setData] = useState<CellValue[][]>([["old"]])
            return (
                <>
                    <button
                        onClick={() => {
                            setData([["new"]])
                            ref.current?.invalidate()
                        }}
                    >
                        update
                    </button>
                    <VoxSheet
                        ref={ref}
                        columns={cols("A")}
                        totalRows={1}
                        fetchRows={fromData(data)}
                    />
                </>
            )
        }
        render(<Host />)
        await waitFor(() => expect(ref.current?.getCellValue(0, 0)).toBe("old"))
        fireEvent.click(screen.getByText("update"))
        await waitFor(() => expect(ref.current?.getCellValue(0, 0)).toBe("new"))
    })

    it("keeps the row count until the answer arrives, and finds rows added to an empty sheet", async () => {
        const data: CellValue[][] = letters(40, 1)
        const view = await setup(data, { totalRows: 0 })
        const rowCount = () => screen.getByRole("grid").getAttribute("aria-rowcount")
        expect(rowCount()).toBe("41")
        act(() => view.ref.current.invalidate())
        expect(rowCount()).toBe("41")
        data.length = 0
        act(() => view.ref.current.invalidate())
        await waitFor(() => expect(rowCount()).toBe("1"))
        data.push(["added"])
        act(() => view.ref.current.invalidate())
        await waitFor(() => expect(view.ref.current.getCellValue(0, 0)).toBe("added"))
    })

    it("fetches a partly filled chunk again when rows are added, once", async () => {
        const data = letters(3, 1)
        const fetchRows = vi.fn<FetchRowsFn>(async (query, signal) => {
            const { total: _total, ...rest } = await fromData(data)(query, signal)
            return rest
        })
        const view = await setup(data, { fetchRows })
        data.push(["added"])
        // 1 行多く伝えても、足りない分を取り続けない。
        view.update({ totalRows: 5 })
        await waitFor(() => expect(view.ref.current.getCellValue(3, 0)).toBe("added"))
        const calls = fetchRows.mock.calls.length
        await act(() => new Promise<void>((r) => setTimeout(r, 300)))
        expect(fetchRows.mock.calls.length).toBe(calls)
    })
})

describe("accessibility and server rendering", () => {
    it("names the grid and announces its states", async () => {
        const fetchRows: FetchRowsFn = async () => ({ data: [], ids: [], ordinals: [], total: 0 })
        render(
            <VoxSheet
                columns={cols("A")}
                totalRows={0}
                fetchRows={fetchRows}
                aria-label="Orders"
            />,
        )
        const grid = screen.getByRole("grid", { name: "Orders" })
        expect(grid.getAttribute("aria-multiselectable")).toBe("true")
        expect(grid.getAttribute("aria-busy")).toBe("true")
        await waitFor(() => expect(screen.getByRole("status").textContent).toBe("No rows"))
        expect(grid.getAttribute("aria-busy")).toBe("false")
    })

    it("hydrates without a mismatch, then measures the row numbers", async () => {
        const context = { font: "", measureText: (s: string) => ({ width: s.length * 12 }) }
        const getContext = vi
            .spyOn(HTMLCanvasElement.prototype, "getContext")
            .mockReturnValue(context as unknown as null)
        const errors = vi.spyOn(console, "error").mockImplementation(() => {})
        const element = (
            <VoxSheet columns={cols("A")} totalRows={1_000_000} fetchRows={fromData([["a"]])} />
        )
        const container = document.body.appendChild(document.createElement("div"))
        container.innerHTML = renderToString(element)
        const width = () => container.querySelector<HTMLElement>(".vox-corner")!.style.width
        const before = width()
        const recovered = vi.fn()
        const root = await act(async () =>
            hydrateRoot(container, element, { onRecoverableError: recovered }),
        )
        expect(recovered).not.toHaveBeenCalled()
        expect(
            errors.mock.calls.filter(([m]) => /hydrat|useLayoutEffect/i.test(String(m))),
        ).toEqual([])
        expect(width()).not.toBe(before)
        act(() => root.unmount())
        container.remove()
        getContext.mockRestore()
        errors.mockRestore()
    })
})
