import { describe, expect, it, vi } from "vitest"
import { createRef, useState } from "react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { VoxSheet } from "./VoxSheet"
import type {
    CellValue,
    Column,
    FetchRowsFn,
    PlatformAdapter,
    SelectionStats,
    VoxSheetHandle,
    VoxSheetProps,
} from "./types"

// データの取り違え・消失や、操作できなくなる不具合が戻らないようにするテスト。

const fromData =
    (data: CellValue[][]): FetchRowsFn =>
    async ({ offset, limit }) => {
        const slice = data.slice(offset, offset + limit)
        return {
            data: slice,
            ids: slice.map((_, i) => `id-${offset + i}`),
            ordinals: slice.map((_, i) => offset + i + 1),
            total: data.length,
        }
    }
const numbered = (rows: number, columns = 1): CellValue[][] =>
    Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => `${r}-${c}`))
const cols = (...names: string[]): Column[] => names.map((name) => ({ name }))
const grid = () => screen.getByRole("grid")
const key = (k: string, init: object = {}) => fireEvent.keyDown(grid(), { key: k, ...init })
const paste = (text: string) => fireEvent.paste(grid(), { clipboardData: { getData: () => text } })
const sleep = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)))

/** 解決を外から操作できる Promise。 */
const deferred = () => {
    let resolve = () => {}
    const promise = new Promise<void>((done) => (resolve = done))
    return { promise, resolve: () => resolve() }
}

const setup = async (data: CellValue[][], props: Partial<VoxSheetProps> = {}) => {
    const ref = createRef<VoxSheetHandle>()
    const columns = cols(...(data[0] ?? ["x"]).map((_, i) => `C${i}`))
    const fetchRows = fromData(data)
    const element = (over: Partial<VoxSheetProps> = {}) => (
        <VoxSheet
            ref={ref}
            columns={columns}
            totalRows={data.length}
            fetchRows={fetchRows}
            {...props}
            {...over}
        />
    )
    const view = render(element())
    if (data.length > 0) {
        await waitFor(() => expect(ref.current?.getCellValue(0, 0)).not.toBeUndefined())
    } else {
        await waitFor(() => expect(screen.getByText("No rows")).toBeInTheDocument())
    }
    const body = view.container.querySelector(".vox-body") as HTMLElement
    return {
        ref: ref as { current: VoxSheetHandle },
        container: view.container,
        body,
        update: (over: Partial<VoxSheetProps>) => view.rerender(element(over)),
        focus: (row: number, col: number) => act(() => ref.current!.focusCell(row, col)),
        select: (r1: number, c1: number, r2: number, c2: number) =>
            act(() =>
                ref.current!.setSelection([
                    { start: { row: r1, col: c1 }, end: { row: r2, col: c2 } },
                ]),
            ),
        rowAt: (row: number) =>
            view.container.querySelector(`.vox-row[aria-rowindex="${row + 2}"]`) as HTMLElement,
        editor: () => view.container.querySelector(".vox-cell-input") as HTMLInputElement | null,
        scrollTo: (top: number) => {
            body.scrollTop = top
            fireEvent.scroll(body)
        },
    }
}

const silent = (over: PlatformAdapter = {}): PlatformAdapter => ({
    notify: vi.fn(() => "id"),
    ...over,
})

describe("values are not lost or written to the wrong place", () => {
    it("keeps the cells when a cut could not reach the clipboard", async () => {
        const onError = vi.fn()
        const platform = silent()
        const { ref, focus } = await setup([["a"]], { platform, onError })
        focus(0, 0)
        key("x", { ctrlKey: true })
        await waitFor(() => expect(onError).toHaveBeenCalled())
        expect(ref.current.getCellValue(0, 0)).toBe("a")
        expect(platform.notify).toHaveBeenCalledWith("error", "Could not copy to the clipboard")
    })

    it("does not clear other records when the order changes during a cut", async () => {
        const gate = deferred()
        const platform = silent({ clipboard: { writeText: () => gate.promise } })
        const { ref, focus, update } = await setup(numbered(3), { platform })
        focus(0, 0)
        key("x", { ctrlKey: true })
        update({ sort: [{ column: "C0", direction: "desc" }] })
        await act(async () => gate.resolve())
        expect(ref.current.getLocalEdits()).toEqual([])
    })

    it("does not paste into other records when the order changes while rows are added", async () => {
        const gate = deferred()
        const platform = silent()
        const { ref, focus, update } = await setup(numbered(2), {
            platform,
            onAppendRow: () => gate.promise,
        })
        focus(1, 0)
        paste("P1\nP2")
        update({
            sort: [{ column: "C0", direction: "desc" }],
            fetchRows: fromData(numbered(3)),
            totalRows: 3,
        })
        await sleep(100)
        await act(async () => gate.resolve())
        await sleep(20)
        expect(ref.current.getLocalEdits()).toEqual([])
        expect(platform.notify).toHaveBeenCalledWith(
            "info",
            "The rows changed while waiting, so nothing was done",
        )
    })

    it("still pastes when the host refetches with a new queryKey after adding rows", async () => {
        const gate = deferred()
        const { ref, focus, update } = await setup(numbered(2), {
            onAppendRow: () => gate.promise,
        })
        focus(1, 0)
        paste("P1\nP2")
        update({ queryKey: 1, fetchRows: fromData(numbered(3)), totalRows: 3 })
        await sleep(150)
        await act(async () => gate.resolve())
        await waitFor(() => expect(ref.current.getCellValue(2, 0)).toBe("P2"))
        expect(ref.current.getCellValue(1, 0)).toBe("P1")
    })

    it("fetches the source rows of an autofill that are not loaded", async () => {
        const { ref, container, select, scrollTo, rowAt } = await setup(numbered(1000))
        select(300, 0, 700, 0)
        scrollTo(698 * 28)
        await waitFor(() => expect(ref.current.getCellValue(700, 0)).toBe("700-0"))
        expect(ref.current.getCellValue(300, 0)).toBeUndefined()
        fireEvent.mouseDown(container.querySelector(".vox-fill-handle")!)
        fireEvent.mouseEnter(rowAt(702).querySelector(".vox-cell")!)
        fireEvent.mouseUp(window)
        await waitFor(() => expect(ref.current.getCellValue(702, 0)).toBe("301-0"))
        expect(ref.current.getCellValue(701, 0)).toBe("300-0")
    })

    it("leaves the value alone when an editor is opened and closed", async () => {
        const columns: Column[] = [
            { name: "D", type: "date" },
            { name: "E", type: "date" },
            { name: "S", type: "string" },
            { name: "N" },
        ]
        const onCellChange = vi.fn()
        const { ref, focus, editor } = await setup(
            [["2024-01-31T10:00:00Z", 1706659200000, null, 5]],
            { columns, onCellChange },
        )
        for (let c = 0; c < 4; c++) {
            focus(0, c)
            key("F2")
            fireEvent.keyDown(editor()!, { key: "Enter" })
            expect(editor()).toBeNull()
        }
        expect(onCellChange).not.toHaveBeenCalled()
        expect(ref.current.getCellValue(0, 0)).toBe("2024-01-31T10:00:00Z")
    })

    it("does not save the character typed on a date cell", async () => {
        const { ref, focus, editor } = await setup([["2024-01-31"]], {
            columns: [{ name: "D", type: "date" }],
        })
        focus(0, 0)
        key("2")
        expect(editor()!.value).toBe("2024-01-31")
        fireEvent.keyDown(editor()!, { key: "Enter" })
        expect(ref.current.getLocalEdits()).toEqual([])
    })

    it("keeps unsaved edits when a column is renamed from its header", async () => {
        const ref = createRef<VoxSheetHandle>()
        const fetchRows = fromData([["a", "b"]])
        const Host = () => {
            const [columns, setColumns] = useState(cols("A", "B"))
            const [sort, setSort] = useState([{ column: "A", direction: "asc" as const }])
            return (
                <VoxSheet
                    ref={ref}
                    columns={columns}
                    totalRows={1}
                    fetchRows={fetchRows}
                    sort={sort}
                    onColumnRename={(i, name) => {
                        setColumns((prev) => prev.map((c, j) => (j === i ? { ...c, name } : c)))
                        setSort([{ column: name, direction: "asc" }])
                    }}
                />
            )
        }
        render(<Host />)
        await waitFor(() => expect(ref.current!.getCellValue(0, 0)).toBe("a"))
        act(() => ref.current!.focusCell(0, 0))
        paste("edited")
        await waitFor(() => expect(ref.current!.getCellValue(0, 0)).toBe("edited"))
        fireEvent.doubleClick(screen.getByText("A"))
        const input = screen.getByDisplayValue("A")
        fireEvent.change(input, { target: { value: "A2" } })
        fireEvent.keyDown(input, { key: "Enter" })
        expect(screen.getByText("A2")).toBeInTheDocument()
        await sleep(150)
        expect(ref.current!.getCellValue(0, 0)).toBe("edited")
    })
})

describe("the selection stays inside the sheet", () => {
    it("drops rows that no longer exist after filtering", async () => {
        const onAppendRow = vi.fn()
        const { ref, focus, update } = await setup(numbered(100), { onAppendRow })
        focus(50, 0)
        update({ search: "x", fetchRows: fromData(numbered(3)), totalRows: 3 })
        await waitFor(() => expect(ref.current.getActiveCell()).toBeNull())
        expect(ref.current.getSelection()).toEqual([])
        key("Enter")
        paste("x")
        act(() => ref.current.startEdit(50, 0))
        await sleep(20)
        expect(onAppendRow).not.toHaveBeenCalled()
        expect(ref.current.getLocalEdits()).toEqual([])
    })

    it("keeps the selection while the row count is not known yet", async () => {
        const { ref, focus, update } = await setup(numbered(3), { totalRows: 0 })
        focus(2, 0)
        update({ sort: [{ column: "C0", direction: "desc" }] })
        await sleep(200)
        expect(ref.current.getActiveCell()).toEqual({ row: 2, col: 0 })
    })

    it("follows the columns by name when some are hidden or inserted", async () => {
        const columns = cols("A", "B", "C")
        const { ref, select, update, editor } = await setup(numbered(2, 3), { columns })
        select(0, 1, 1, 2)
        update({ columns: cols("A", "B", "X", "C") })
        expect(ref.current.getSelection()).toEqual([
            { start: { row: 0, col: 1 }, end: { row: 1, col: 1 } },
            { start: { row: 0, col: 3 }, end: { row: 1, col: 3 } },
        ])
        update({ columns: cols("A") })
        expect(ref.current.getSelection()).toEqual([])
        expect(ref.current.getActiveCell()).toBeNull()
        key("x")
        expect(editor()).toBeNull()
    })

    it("pastes from the first row of an empty sheet", async () => {
        const rows: CellValue[][] = []
        const fetchRows: FetchRowsFn = (query, signal) => fromData(rows)(query, signal)
        const { ref, update } = await setup([], { fetchRows })
        const onAppendRow = vi.fn((_at: number, count = 1) => {
            for (let i = 0; i < count; i++) rows.push([null])
            update({ queryKey: rows.length, totalRows: rows.length })
        })
        update({ onAppendRow })
        fireEvent.mouseDown(screen.getByRole("columnheader"))
        fireEvent.mouseUp(window)
        expect(ref.current.getSelection()).toEqual([])
        paste("x\ny")
        await waitFor(() => expect(ref.current.getCellValue(1, 0)).toBe("y"))
        expect(onAppendRow).toHaveBeenCalledWith(0, 2)
        expect(ref.current.getCellValue(0, 0)).toBe("x")
    })
})

describe("fetching", () => {
    it("does not repeat a failed request until asked", async () => {
        const fetchRows = vi.fn<FetchRowsFn>().mockRejectedValue(new Error("down"))
        const onError = vi.fn()
        render(
            <VoxSheet columns={cols("A")} totalRows={5} fetchRows={fetchRows} onError={onError} />,
        )
        await sleep(500)
        expect(fetchRows).toHaveBeenCalledTimes(1)
        expect(onError).toHaveBeenCalledTimes(1)
        fireEvent.click(screen.getByText("Retry"))
        await waitFor(() => expect(fetchRows).toHaveBeenCalledTimes(2))
    })

    it("shows loading, not empty, until the first answer", async () => {
        const gate = deferred()
        const fetchRows: FetchRowsFn = async () => {
            await gate.promise
            return { data: [], ids: [], ordinals: [], total: 0 }
        }
        render(<VoxSheet columns={cols("A")} totalRows={0} fetchRows={fetchRows} />)
        expect(screen.getByText("Loading…")).toBeInTheDocument()
        await sleep(300)
        expect(screen.getByText("Loading…")).toBeInTheDocument()
        expect(screen.queryByText("No rows")).toBeNull()
        await act(async () => gate.resolve())
        expect(screen.getByText("No rows")).toBeInTheDocument()
    })

    it("cancels requests for rows that were scrolled past", async () => {
        const signals = new Map<number, AbortSignal>()
        const all = fromData(numbered(5000))
        const fetchRows: FetchRowsFn = async (query, signal) => {
            signals.set(query.offset, signal)
            if (query.offset === 1000) await new Promise(() => {})
            return all(query, signal)
        }
        const { ref, scrollTo } = await setup(numbered(5000), { fetchRows })
        scrollTo(1100 * 28)
        await waitFor(() => expect(signals.has(1000)).toBe(true))
        scrollTo(3100 * 28)
        await waitFor(() => expect(ref.current.getCellValue(3100, 0)).toBe("3100-0"))
        expect(signals.get(1000)!.aborted).toBe(true)
        expect(signals.get(3000)!.aborted).toBe(false)
    })

    it("does not loop when callbacks are written inline and set state", async () => {
        let calls = 0
        const fetchRows = fromData([[1], [2]])
        const ref = createRef<VoxSheetHandle>()
        const Host = () => {
            const [stats, setStats] = useState<SelectionStats | null>(null)
            const [, setDirty] = useState(false)
            return (
                <>
                    <output>{stats?.sum}</output>
                    <VoxSheet
                        ref={ref}
                        columns={cols("A")}
                        totalRows={2}
                        fetchRows={fetchRows}
                        onDirtyChange={(d) => setDirty(d)}
                        onCellChange={() => {}}
                        onSelectionStats={(s) => {
                            calls++
                            setStats(s)
                        }}
                    />
                </>
            )
        }
        const { container } = render(<Host />)
        await waitFor(() => expect(ref.current!.getCellValue(0, 0)).toBe(1))
        act(() =>
            ref.current!.setSelection([{ start: { row: 0, col: 0 }, end: { row: 1, col: 0 } }]),
        )
        await waitFor(() => expect(container.querySelector("output")!.textContent).toBe("3"))
        expect(calls).toBeLessThan(10)
    })

    it("reports rows that could not be fetched for a copy, and keeps the cells on a cut", async () => {
        const onError = vi.fn()
        const error = new Error("down")
        const writeText = vi.fn()
        const platform = silent({ clipboard: { writeText } })
        const all = fromData(numbered(1000))
        const fetchRows: FetchRowsFn = (query, signal) =>
            query.offset === 0 ? all(query, signal) : Promise.reject(error)
        const { ref, select } = await setup(numbered(1000), { fetchRows, platform, onError })
        select(0, 0, 999, 0)
        key("x", { ctrlKey: true })
        await waitFor(() => expect(onError).toHaveBeenCalledWith(error, { phase: "fetch" }))
        expect(platform.notify).toHaveBeenCalledWith("error", "Failed to load rows")
        await sleep(20)
        expect(writeText).not.toHaveBeenCalled()
        expect(ref.current.getLocalEdits()).toEqual([])
    })

    it("returns row ids", async () => {
        const { ref } = await setup(numbered(1000))
        expect(ref.current.getRowId(1)).toBe("id-1")
        expect(ref.current.getRowId(900)).toBeUndefined()
    })
})

describe("keyboard", () => {
    it("runs menu items by key without moving the cell behind", async () => {
        const { ref, focus, rowAt } = await setup(numbered(5), { onInsertRow: vi.fn() })
        focus(1, 0)
        fireEvent.contextMenu(rowAt(1).querySelector(".vox-cell")!)
        const item = screen.getAllByRole("menuitem")[0]!
        fireEvent.keyDown(item, { key: "ArrowDown" })
        // false なら preventDefault されており、ブラウザは click を起こさない。
        expect(fireEvent.keyDown(document.activeElement!, { key: "Enter" })).toBe(true)
        expect(fireEvent.keyDown(document.activeElement!, { key: " " })).toBe(true)
        expect(ref.current.getActiveCell()).toEqual({ row: 1, col: 0 })
    })

    it("leaves Enter on a header button to the button", async () => {
        const { ref, focus } = await setup(numbered(5), { onSortChange: vi.fn() })
        focus(1, 0)
        const button = screen.getByRole("button", { name: "Sort C0" })
        expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(true)
        fireEvent.keyDown(button, { key: "ArrowDown" })
        expect(ref.current.getActiveCell()).toEqual({ row: 2, col: 0 })
    })

    it("starts from the first cell and lets Tab leave at the end of a row", async () => {
        const { ref } = await setup(numbered(3, 2))
        act(() => grid().focus())
        expect(grid().tabIndex).toBe(-1)
        key("ArrowDown")
        expect(ref.current.getActiveCell()).toEqual({ row: 0, col: 0 })
        expect(key("Tab", { shiftKey: true })).toBe(true)
        expect(key("Tab")).toBe(false)
        expect(key("Tab")).toBe(true)
        expect(ref.current.getActiveCell()).toEqual({ row: 0, col: 1 })
        act(() => (document.activeElement as HTMLElement).blur())
        expect(grid().tabIndex).toBe(0)
    })

    it("selects all with CapsLock on", async () => {
        const { ref } = await setup(numbered(2, 2))
        key("A", { ctrlKey: true })
        expect(ref.current.getSelection()).toEqual([
            { start: { row: 0, col: 0 }, end: { row: 1, col: 1 }, kind: "all" },
        ])
    })

    it("moves to the row added by Enter, once per request", async () => {
        const gate = deferred()
        const onAppendRow = vi.fn(() => gate.promise)
        const { ref, focus, update } = await setup(numbered(2), { onAppendRow })
        focus(1, 0)
        key("Enter")
        key("Enter")
        expect(onAppendRow.mock.calls).toEqual([[2, 1]])
        update({ fetchRows: fromData(numbered(3)), queryKey: 1, totalRows: 3 })
        await act(async () => gate.resolve())
        await waitFor(() => expect(ref.current.getActiveCell()).toEqual({ row: 2, col: 0 }))
    })

    it("reports a failed row request from a paste and from Enter", async () => {
        const onError = vi.fn()
        const error = new Error("no")
        const { focus } = await setup(numbered(1), {
            onError,
            onAppendRow: () => Promise.reject(error),
        })
        focus(0, 0)
        paste("a\nb")
        await waitFor(() => expect(onError).toHaveBeenCalledWith(error, { phase: "commit" }))
        key("Enter")
        await waitFor(() => expect(onError).toHaveBeenCalledTimes(2))
    })

    it("shows the cells changed by undo", async () => {
        const { ref, body, focus } = await setup(numbered(500))
        focus(0, 0)
        paste("x\ny")
        await waitFor(() => expect(ref.current.getCellValue(1, 0)).toBe("y"))
        body.scrollTop = 28 * 300
        focus(300, 0)
        key("z", { ctrlKey: true })
        expect(ref.current.getSelection()).toEqual([
            { start: { row: 0, col: 0 }, end: { row: 1, col: 0 } },
        ])
        expect(body.scrollTop).toBe(0)
    })
})

describe("scrolling", () => {
    it("does not jump back to the search hit when the zoom changes", async () => {
        const currentSearchHit = { row: 100, col: 0 }
        const { body, scrollTo, update } = await setup(numbered(500), { currentSearchHit })
        expect(body.scrollTop).toBeGreaterThan(0)
        scrollTo(28 * 300)
        update({ zoom: 0.5 })
        expect(body.scrollTop).toBe(14 * 300)
    })

    it("shows the column of the search hit, and cells next to the frozen columns", async () => {
        const { ref, body, update } = await setup(numbered(3, 10), { frozenColumns: 1 })
        Object.defineProperty(body, "clientWidth", { value: 400 })
        update({ currentSearchHit: { row: 0, col: 9 } })
        expect(body.scrollLeft).toBe(52 + 120 * 10 - 400)
        act(() => ref.current.scrollToCell(0, 1))
        expect(body.scrollLeft).toBe(0)
        act(() => ref.current.scrollToCell(0, 3))
        expect(body.scrollLeft).toBe(240)
    })

    it("keeps the editor while its row is scrolled away", async () => {
        const { focus, editor, scrollTo } = await setup(numbered(500))
        focus(2, 0)
        key("q")
        const input = editor()
        scrollTo(28 * 300)
        expect(editor()).toBe(input)
        expect(document.activeElement).toBe(input)
    })

    it("reaches the last row of a sheet taller than the browser allows", async () => {
        // jsdom では高さを測れないため、上限は 1,000 万 px になる。
        const total = 1_000_000
        const fetchRows: FetchRowsFn = async ({ offset, limit }) => {
            const size = Math.min(limit, total - offset)
            const rows = Array.from({ length: size }, (_, i) => offset + i)
            return { data: rows.map((r) => [r]), ids: rows, ordinals: rows, total }
        }
        const { ref, container, body, scrollTo, rowAt, select } = await setup([[0]], {
            fetchRows,
            totalRows: total,
        })
        const spacer = container.querySelector(".vox-scroll-spacer") as HTMLElement
        expect(spacer.style.height).toBe("10000000px")
        select(0, 0, total - 1, 0)
        scrollTo(10_000_000)
        await waitFor(() => expect(ref.current.getCellValue(total - 1, 0)).toBe(total - 1))
        expect(parseFloat(rowAt(total - 1).style.top)).toBeLessThanOrEqual(10_000_000 - 28)
        // 選択枠がスクロール範囲を広げない（jsdom は大きな px を丸めるので、少し余裕を見る）。
        const outline = container.querySelector(".vox-selection-outline") as HTMLElement
        const bottom = parseFloat(outline.style.top) + parseFloat(outline.style.height)
        expect(bottom).toBeLessThan(10_000_000 + 50)
        act(() => ref.current.scrollToRow(500_000))
        fireEvent.scroll(body)
        expect(rowAt(500_000)).not.toBeNull()
    })
})

describe("header", () => {
    it("replaces the sort when a sort mode is picked, and adds with Shift", async () => {
        const columns: Column[] = [
            { name: "A" },
            { name: "B", sortModes: [{ id: "num", label: "Number" }] },
        ]
        const onSortChange = vi.fn()
        const sort = [{ column: "A", direction: "asc" as const }]
        await setup(numbered(1, 2), { columns, sort, onSortChange })
        const open = () => fireEvent.click(screen.getByRole("button", { name: "Sort options: B" }))
        const spec = { column: "B", direction: "asc", mode: "num" }
        open()
        fireEvent.click(screen.getByRole("menuitem"))
        expect(onSortChange).toHaveBeenLastCalledWith([spec])
        open()
        fireEvent.click(screen.getByRole("menuitem"), { shiftKey: true })
        expect(onSortChange).toHaveBeenLastCalledWith([...sort, spec])
    })

    it("uses labels for the header buttons and the default validation message", async () => {
        const platform = silent()
        const { focus, editor } = await setup([["a"]], {
            platform,
            columns: [{ name: "A", validate: () => false }],
            onSortChange: vi.fn(),
            onFilterButtonClick: vi.fn(),
            onAddColumn: vi.fn(),
            labels: {
                sortButton: "並べ替え",
                filterButton: "絞り込み",
                addColumn: "列を追加",
                invalidValue: "正しくない値です",
            },
        })
        expect(screen.getByRole("button", { name: "並べ替え A" })).toBeInTheDocument()
        expect(screen.getByRole("button", { name: "絞り込み A" })).toBeInTheDocument()
        expect(screen.getByTitle("列を追加")).toBeInTheDocument()
        focus(0, 0)
        key("x")
        fireEvent.keyDown(editor()!, { key: "Enter" })
        expect(platform.notify).toHaveBeenCalledWith("error", "正しくない値です")
    })

    it("writes CSV with a BOM", async () => {
        const saveFile = vi.fn()
        const { focus, rowAt } = await setup([["あ"]], { platform: silent({ saveFile }) })
        focus(0, 0)
        fireEvent.contextMenu(rowAt(0).querySelector(".vox-cell")!)
        fireEvent.click(screen.getByText("Export selection as CSV"))
        await waitFor(() => expect(saveFile).toHaveBeenCalled())
        expect(saveFile.mock.calls[0]![0].data).toBe("\uFEFFあ")
    })
})
