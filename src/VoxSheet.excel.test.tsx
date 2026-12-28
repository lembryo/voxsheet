import { describe, expect, it, vi } from "vitest"
import { createRef, useState } from "react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { VoxSheet } from "./VoxSheet"
import type {
    CellValue,
    Column,
    FetchRowsFn,
    MenuContext,
    MenuItem,
    Selection,
    VoxSheetHandle,
    VoxSheetProps,
} from "./types"

// 切り取りの保留・まとめての移動・メニューの変更・選択の種類など、ホストと組み合わせる操作のテスト。
// jsdom では要素の位置がすべて 0 なので、行番号は幅 52、列は幅 120、行は高さ 28 として座標を決める。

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
const letters = (rows: number, columns: number): CellValue[][] =>
    Array.from({ length: rows }, (_, r) => Array.from({ length: columns }, (_, c) => `${r}-${c}`))
const key = (k: string, init: object = {}) =>
    fireEvent.keyDown(screen.getByRole("grid"), { key: k, ...init })

const setup = async (data: CellValue[][], props: Partial<VoxSheetProps> = {}) => {
    const ref = createRef<VoxSheetHandle>()
    const element = (more: Partial<VoxSheetProps> = {}) => (
        <VoxSheet
            ref={ref}
            columns={cols(...data[0]!.map((_, i) => `C${i}`))}
            totalRows={data.length}
            fetchRows={fetchRows}
            {...props}
            {...more}
        />
    )
    const fetchRows = fromData(data)
    const view = render(element())
    await waitFor(() => expect(ref.current?.getCellValue(0, 0)).not.toBeUndefined())
    // 高さ 0 のままだと、どこを指しても「下の端」になり、ドラッグ中にスクロールしてしまう。
    view.container.querySelector(".vox-body")!.getBoundingClientRect = () =>
        new DOMRect(0, 0, 1000, 1000)
    const all = <T extends HTMLElement>(selector: string) =>
        Array.from(view.container.querySelectorAll<T>(selector))
    const cell = (row: number, col: number) =>
        all(".vox-row")[row]!.querySelectorAll<HTMLElement>(".vox-cell")[col]!
    return {
        ...view,
        ref: ref as { current: VoxSheetHandle },
        update: (more: Partial<VoxSheetProps>) => view.rerender(element(more)),
        all,
        cell,
        label: (col: number) => all(".vox-header-label")[col]!,
        rowHeader: (row: number) => all(".vox-row-header")[row]!,
    }
}

/** 押す（pointerdown のあとに mousedown が届く。ブラウザと同じ順）。 */
const press = (el: Element, x: number, y: number, init: object = {}) => {
    const at = { clientX: x, clientY: y, button: 0, pointerId: 1, ...init }
    fireEvent.pointerDown(el, at)
    fireEvent.mouseDown(el, at)
}
const move = (x: number, y: number) =>
    fireEvent.pointerMove(window, { clientX: x, clientY: y, pointerId: 1 })
const release = (x: number, y: number, init: object = {}) => {
    fireEvent.pointerUp(window, { clientX: x, clientY: y, pointerId: 1, ...init })
    fireEvent.mouseUp(window, { clientX: x, clientY: y, ...init })
}
const click = (el: Element, x = 0, y = 0, init: object = {}) => {
    press(el, x, y, init)
    release(x, y, init)
}

const range = (r1: number, c1: number, r2: number, c2: number, kind?: Selection["kind"]) => ({
    start: { row: r1, col: c1 },
    end: { row: r2, col: c2 },
    ...(kind ? { kind } : {}),
})
const select = (ref: { current: VoxSheetHandle }, ...sel: Selection[]) =>
    act(() => ref.current.setSelection(sel))

describe("deferred cut (onCut / cutRange)", () => {
    it("only reports the range, from the keyboard and the menu", async () => {
        const onCut = vi.fn()
        const onCellChange = vi.fn()
        const writeText = vi.fn(async () => {})
        const { ref, cell } = await setup(letters(3, 3), {
            onCut,
            onCellChange,
            platform: { clipboard: { writeText } },
        })
        select(ref, range(2, 1, 0, 0))
        key("x", { ctrlKey: true })
        expect(onCut).toHaveBeenCalledTimes(1)
        expect(onCut).toHaveBeenCalledWith(range(0, 0, 2, 1))
        fireEvent.contextMenu(cell(0, 0))
        fireEvent.click(screen.getByRole("menuitem", { name: "Cut" }))
        expect(onCut).toHaveBeenCalledTimes(2)
        expect(writeText).not.toHaveBeenCalled()
        expect(onCellChange).not.toHaveBeenCalled()
    })

    it("does nothing without a selection or in readOnly, and refuses several ranges", async () => {
        const onCut = vi.fn()
        const notify = vi.fn(() => "id")
        const { ref, update } = await setup(letters(3, 3), { onCut, platform: { notify } })
        key("x", { ctrlKey: true })
        expect(notify).not.toHaveBeenCalled()
        select(ref, range(0, 0, 0, 0), range(2, 2, 2, 2))
        key("x", { ctrlKey: true })
        expect(notify).toHaveBeenCalledWith("error", "Only one range can be cut at a time")
        select(ref, range(0, 0, 0, 0))
        update({ readOnly: true })
        key("x", { ctrlKey: true })
        expect(onCut).not.toHaveBeenCalled()
    })

    it("draws the outline and removes it with null", async () => {
        const { all, update } = await setup(letters(4, 3), { cutRange: range(2, 1, 1, 0) })
        expect(all(".vox-cut-outline").map((el) => el.style.cssText)).toEqual([
            "left: 52px; width: 240px; top: 28px; height: 56px;",
        ])
        update({ cutRange: range(1, 0, 99, 99) })
        expect(all(".vox-cut-outline")[0]!.style).toMatchObject({ width: "360px", height: "84px" })
        update({ cutRange: range(50, 0, 60, 0) })
        expect(all(".vox-cut-outline")).toHaveLength(0)
        update({ cutRange: null })
        expect(all(".vox-cut-outline")).toHaveLength(0)
    })

    it("splits the outline at the frozen rows and columns", async () => {
        const { all } = await setup(letters(4, 3), {
            cutRange: range(0, 0, 2, 2),
            frozenRows: 1,
            frozenColumns: 1,
        })
        expect(all(".vox-cut-outline")).toHaveLength(4)
        expect(all(".vox-frozen-band .vox-cut-outline")).toHaveLength(2)
        expect(all(".vox-frozen-outline-layer .vox-cut-outline")).toHaveLength(2)
    })

    it("cancels with Escape, but not while editing, in a menu or dragging", async () => {
        const onCutCancel = vi.fn()
        const { ref, cell, label, update } = await setup(letters(3, 3), {
            cutRange: range(0, 0, 0, 0),
            onCutCancel,
            onColumnsMove: vi.fn(),
        })
        act(() => ref.current.startEdit(1, 1))
        fireEvent.keyDown(document.querySelector(".vox-cell-input")!, { key: "Escape" })
        expect(ref.current.isEditing()).toBe(false)
        fireEvent.contextMenu(cell(0, 0))
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
        expect(screen.queryByRole("menu")).toBeNull()
        press(label(0), 60, 0)
        move(200, 0)
        key("Escape")
        expect(onCutCancel).not.toHaveBeenCalled()
        key("Escape")
        expect(onCutCancel).toHaveBeenCalledTimes(1)
        update({ cutRange: null })
        key("Escape")
        expect(onCutCancel).toHaveBeenCalledTimes(1)
    })
})

describe("moving columns (onColumnsMove)", () => {
    it("moves the selected columns together to the right end", async () => {
        const onColumnsMove = vi.fn()
        const onColumnReorder = vi.fn()
        const { ref, label, all } = await setup(letters(2, 5), { onColumnsMove, onColumnReorder })
        select(ref, range(0, 1, 1, 2, "columns"))
        press(label(1), 180, 0)
        expect(ref.current.getSelection()).toEqual([range(0, 1, 1, 2, "columns")])
        move(595, 0)
        expect(all(".vox-header-cell--dragging")).toHaveLength(2)
        expect(all(".vox-header-cell")[4]).toHaveClass("vox-header-cell--drop-after")
        release(595, 0)
        expect(onColumnsMove.mock.calls).toEqual([[1, 2, 5]])
        expect(onColumnReorder).not.toHaveBeenCalled()
        expect(ref.current.getSelection()).toEqual([range(0, 1, 1, 2, "columns")])
    })

    it("selects just the clicked column when it is not dragged", async () => {
        const onColumnsMove = vi.fn()
        const { ref, label } = await setup(letters(2, 4), { onColumnsMove })
        select(ref, range(0, 1, 1, 2, "columns"))
        click(label(2), 300, 0)
        expect(ref.current.getSelection()).toEqual([range(0, 2, 1, 2, "columns")])
        expect(ref.current.getActiveCell()).toEqual({ row: 0, col: 2 })
        expect(onColumnsMove).not.toHaveBeenCalled()
    })

    it("moves one column when it was not selected, and ignores drops in place", async () => {
        const onColumnsMove = vi.fn()
        const { ref, label } = await setup(letters(2, 4), { onColumnsMove })
        select(ref, range(0, 1, 1, 2, "columns"))
        press(label(3), 420, 0)
        move(10, 0)
        release(10, 0)
        expect(onColumnsMove.mock.calls).toEqual([[3, 1, 0]])
        press(label(3), 420, 0)
        move(340, 0) // 左隣の列の右半分 = いまと同じ場所
        release(340, 0)
        expect(onColumnsMove).toHaveBeenCalledTimes(1)
    })

    it("keeps Shift+click for extending, and stops with Escape", async () => {
        const onColumnsMove = vi.fn()
        const { ref, label } = await setup(letters(2, 4), { onColumnsMove })
        click(label(0), 60, 0)
        click(label(2), 300, 0, { shiftKey: true })
        expect(ref.current.getSelection()).toEqual([range(0, 0, 1, 2, "columns")])
        press(label(0), 60, 0)
        move(470, 0)
        fireEvent.keyDown(window, { key: "Escape" })
        release(470, 0)
        expect(onColumnsMove).not.toHaveBeenCalled()
    })

    it("falls back to onColumnReorder in readOnly", async () => {
        const onColumnsMove = vi.fn()
        const onColumnReorder = vi.fn()
        const { label } = await setup(letters(2, 3), {
            onColumnsMove,
            onColumnReorder,
            readOnly: true,
        })
        press(label(0), 60, 0)
        move(300, 0)
        release(300, 0)
        expect(onColumnReorder.mock.calls).toEqual([[0, 2]])
        expect(onColumnsMove).not.toHaveBeenCalled()
    })

    it("does not drag when a rejected edit keeps the editor open", async () => {
        const onColumnsMove = vi.fn()
        const { ref, label } = await setup(letters(2, 3), {
            onColumnsMove,
            columns: [{ name: "A", validate: () => false }, { name: "B" }, { name: "C" }],
            platform: { notify: () => "id" },
        })
        act(() => ref.current.startEdit(0, 0))
        fireEvent.change(document.querySelector(".vox-cell-input")!, { target: { value: "x" } })
        press(label(1), 180, 0)
        move(350, 0)
        release(350, 0)
        expect(ref.current.isEditing()).toBe(true)
        expect(onColumnsMove).not.toHaveBeenCalled()
    })
})

describe("moving rows (onRowsMove)", () => {
    it("moves the selected rows, showing where they land", async () => {
        const onRowsMove = vi.fn()
        const { ref, rowHeader, all } = await setup(letters(6, 2), { onRowsMove })
        select(ref, range(1, 0, 2, 1, "rows"))
        press(rowHeader(1), 10, 40)
        move(10, 28 * 4 + 20)
        expect(all(".vox-row")[4]).toHaveClass("vox-row--drop-after")
        release(10, 28 * 4 + 20)
        expect(onRowsMove.mock.calls).toEqual([[1, 2, 5]])
        expect(all(".vox-row--drop-after")).toHaveLength(0)
    })

    it("selects a range when the row was not selected yet", async () => {
        const onRowsMove = vi.fn()
        const { ref, rowHeader } = await setup(letters(4, 2), { onRowsMove })
        press(rowHeader(1), 10, 40)
        fireEvent.mouseEnter(rowHeader(3))
        release(10, 100)
        expect(ref.current.getSelection()).toEqual([range(1, 0, 3, 1, "rows")])
        expect(onRowsMove).not.toHaveBeenCalled()
        click(rowHeader(2), 10, 70)
        expect(ref.current.getSelection()).toEqual([range(2, 0, 2, 1, "rows")])
    })

    it("counts frozen rows, and does nothing in readOnly", async () => {
        const onRowsMove = vi.fn()
        const { ref, container, rowHeader, update } = await setup(letters(6, 2), {
            onRowsMove,
            frozenRows: 2,
        })
        // 固定行バンドは 0〜56、本体は 56 から始まるように見せる。
        const place = (selector: string, top: number) => {
            const el = container.querySelector(selector)!
            el.getBoundingClientRect = () => new DOMRect(0, top, 300, 200)
        }
        place(".vox-frozen-scroll", 0)
        place(".vox-body", 56)
        select(ref, range(4, 0, 4, 1, "rows"))
        press(rowHeader(4), 10, 56 + 28 * 2 + 5)
        move(10, 30)
        release(10, 30)
        expect(onRowsMove.mock.calls).toEqual([[4, 1, 1]])
        update({ readOnly: true })
        press(rowHeader(4), 10, 117)
        move(10, 30)
        release(10, 30)
        expect(onRowsMove).toHaveBeenCalledTimes(1)
    })
})

describe("moving a range (onRangeMove)", () => {
    const x = (col: number) => 52 + 120 * col
    const y = (row: number) => 28 * row

    it("reports where the top left lands, keeping the grabbed cell under the pointer", async () => {
        const onRangeMove = vi.fn()
        const { ref, all } = await setup(letters(8, 6), { onRangeMove })
        select(ref, range(1, 1, 2, 2))
        expect(all(".vox-grab-edge")).toHaveLength(4)
        // C2（右の列）の上の縁をつかんで、E5 で離す → 左上は D5。
        press(all(".vox-grab-edge")[0]!, x(2) + 10, y(1) + 1)
        move(x(4) + 10, y(4) + 10)
        expect(all(".vox-move-outline").map((el) => el.style.left)).toEqual([`${x(3)}px`])
        release(x(4) + 10, y(4) + 10)
        expect(onRangeMove.mock.calls).toEqual([[range(1, 1, 2, 2), { row: 4, col: 3 }, false]])
        expect(all(".vox-move-outline")).toHaveLength(0)
    })

    it("stays inside the sheet, copies with Ctrl, and ignores a drop in place", async () => {
        const onRangeMove = vi.fn()
        const { ref, all } = await setup(letters(4, 3), { onRangeMove })
        select(ref, range(0, 0, 1, 1))
        press(all(".vox-grab-edge")[0]!, x(0) + 10, 1)
        move(900, 900)
        release(900, 900, { ctrlKey: true })
        expect(onRangeMove.mock.calls).toEqual([[range(0, 0, 1, 1), { row: 2, col: 1 }, true]])
        press(all(".vox-grab-edge")[0]!, x(0) + 10, 1)
        move(x(0) + 40, 5)
        release(x(0) + 40, 5)
        press(all(".vox-grab-edge")[0]!, x(0) + 10, 1)
        move(300, 80)
        fireEvent.keyDown(window, { key: "Escape" })
        release(300, 80)
        expect(onRangeMove).toHaveBeenCalledTimes(1)
    })

    it("offers no edge without the callback, in readOnly, while editing or for two ranges", async () => {
        const { ref, all, update } = await setup(letters(4, 3))
        select(ref, range(0, 0, 1, 1))
        expect(all(".vox-grab-edge")).toHaveLength(0)
        const onRangeMove = vi.fn()
        update({ onRangeMove, readOnly: true })
        expect(all(".vox-grab-edge")).toHaveLength(0)
        update({ onRangeMove })
        expect(all(".vox-grab-edge")).toHaveLength(4)
        act(() => ref.current.startEdit(0, 0))
        expect(all(".vox-grab-edge")).toHaveLength(0)
        act(() => void ref.current.commitEdit())
        select(ref, range(0, 0, 0, 0), range(2, 2, 2, 2))
        expect(all(".vox-grab-edge")).toHaveLength(0)
    })

    it("passes Shift+click on the edge to the cell below", async () => {
        const onRangeMove = vi.fn()
        const { ref, all } = await setup(letters(4, 3), { onRangeMove })
        select(ref, range(0, 0, 2, 2))
        click(all(".vox-grab-edge")[2]!, x(1) + 10, y(2) + 26, { shiftKey: true })
        expect(ref.current.getSelection()).toEqual([range(0, 0, 2, 1)])
        expect(onRangeMove).not.toHaveBeenCalled()
    })

    it("puts the edges only on the outside when split by frozen columns", async () => {
        const { ref, all } = await setup(letters(4, 3), { onRangeMove: vi.fn(), frozenColumns: 1 })
        select(ref, range(0, 0, 1, 1))
        // 左の部分に 上・左・下、右の部分に 上・下・右。
        expect(all(".vox-grab-edge")).toHaveLength(6)
        expect(all(".vox-frozen-outline-layer .vox-grab-edge")).toHaveLength(3)
    })
})

describe("changing the context menu (contextMenuItems)", () => {
    const names = () => screen.queryAllByRole("menuitem").map((el) => el.textContent)

    it("adds, removes, replaces and disables items", async () => {
        const own = vi.fn()
        const replaced = vi.fn()
        const contextMenuItems = (_: MenuContext, defaults: MenuItem[]): MenuItem[] => [
            "separator",
            ...defaults.flatMap((item): MenuItem[] => {
                if (item === "separator") return [item, item]
                if (item.key === "exportCsv") return []
                if (item.key === "copy") return [{ ...item, onSelect: replaced }]
                if (item.key === "undo") return [{ ...item, disabled: false }]
                return [item]
            }),
            { key: "own", label: "Own", shortcut: "Ctrl+Q", onSelect: own },
            "separator",
        ]
        const { cell, container } = await setup(letters(2, 2), { contextMenuItems })
        fireEvent.contextMenu(cell(0, 0))
        expect(names()).toEqual(["Cut", "Copy", "Paste", "Undo", "Redo", "OwnCtrl+Q"])
        expect(container.querySelectorAll(".vox-context-separator")).toHaveLength(1)
        expect(screen.getByRole("menuitem", { name: "Undo" })).toBeEnabled()
        fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }))
        expect(replaced).toHaveBeenCalledTimes(1)
        fireEvent.contextMenu(cell(0, 0))
        fireEvent.click(screen.getByText("Own"))
        expect(own).toHaveBeenCalledTimes(1)
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("tells where it was opened and what is selected, without listing rows", async () => {
        const contextMenuItems = vi.fn((_: MenuContext, defaults: MenuItem[]) => defaults)
        const place = () => contextMenuItems.mock.lastCall![0]
        const { cell, rowHeader, all } = await setup(letters(3, 2), {
            contextMenuItems,
            onDeleteColumns: vi.fn(),
        })
        fireEvent.contextMenu(cell(1, 1))
        expect(place()).toEqual({
            target: "cell",
            row: 1,
            col: 1,
            selections: [range(1, 1, 1, 1)],
        })
        fireEvent.contextMenu(rowHeader(2))
        expect(place()).toEqual({
            target: "rowHeader",
            row: 2,
            col: null,
            selections: [range(2, 0, 2, 1, "rows")],
        })
        fireEvent.contextMenu(all(".vox-header-cell")[1]!)
        expect(place()).toEqual({
            target: "columnHeader",
            row: null,
            col: 1,
            selections: [range(0, 1, 2, 1, "columns")],
        })
        fireEvent.contextMenu(all(".vox-corner")[0]!)
        expect(place()).toEqual({
            target: "corner",
            row: null,
            col: null,
            selections: [range(0, 0, 2, 1, "all")],
        })
    })

    it("names every built-in item with a stable key", async () => {
        const contextMenuItems = vi.fn((_: MenuContext, defaults: MenuItem[]) => defaults)
        const keys = () =>
            contextMenuItems.mock.lastCall![1].map((i) => (i === "separator" ? "-" : i.key))
        const { cell, all } = await setup(letters(2, 2), {
            contextMenuItems,
            onInsertRow: vi.fn(),
            onDeleteRows: vi.fn(),
            onSortChange: vi.fn(),
            onFilterButtonClick: vi.fn(),
            onInsertColumn: vi.fn(),
            onDeleteColumns: vi.fn(),
            onHideColumns: vi.fn(),
        })
        fireEvent.contextMenu(cell(0, 0))
        expect(keys().join(" ")).toBe(
            "cut copy paste exportCsv - insertRowAbove insertRowBelow - deleteRows - undo redo",
        )
        fireEvent.contextMenu(all(".vox-header-cell")[0]!)
        expect(keys().join(" ")).toBe(
            "sortAsc sortDesc sortClear - filter - insertColumnLeft insertColumnRight - deleteColumns hideColumns",
        )
    })

    it("shows nothing for an empty list, even if items come back later", async () => {
        const { cell, update } = await setup(letters(2, 2), { contextMenuItems: () => [] })
        fireEvent.contextMenu(cell(0, 0))
        expect(screen.queryByRole("menu")).toBeNull()
        update({ contextMenuItems: (_: MenuContext, defaults: MenuItem[]) => defaults })
        expect(screen.queryByRole("menu")).toBeNull()
    })

    it("leaves the corner to the browser without contextMenuItems", async () => {
        const { all } = await setup(letters(2, 2))
        expect(fireEvent.contextMenu(all(".vox-corner")[0]!)).toBe(true)
        expect(screen.queryByRole("menu")).toBeNull()
    })
})

describe("the kind of a selection", () => {
    it("tells a whole row from a cell in a one-column sheet", async () => {
        const { ref, rowHeader, cell } = await setup(letters(5, 1))
        const kind = () => ref.current.getSelection()[0]!.kind
        click(rowHeader(2))
        expect(kind()).toBe("rows")
        click(cell(2, 0))
        expect(kind()).toBeUndefined()
        fireEvent.contextMenu(rowHeader(2))
        expect(kind()).toBe("rows")
    })

    it("follows the keys", async () => {
        const { ref, cell } = await setup(letters(4, 3))
        const kind = () => ref.current.getSelection()[0]!.kind
        click(cell(1, 1))
        key(" ", { shiftKey: true })
        expect(kind()).toBe("rows")
        key("ArrowDown", { shiftKey: true })
        expect(ref.current.getSelection()).toEqual([range(1, 0, 2, 2, "rows")])
        key(" ", { ctrlKey: true })
        expect(ref.current.getSelection()).toEqual([range(0, 0, 3, 2, "all")])
        click(cell(1, 1))
        key(" ", { ctrlKey: true })
        expect(kind()).toBe("columns")
        key("ArrowUp", { shiftKey: true })
        expect(kind()).toBeUndefined()
    })

    it("reports the kind given to setSelection as it is", async () => {
        const onSelectionChange = vi.fn()
        const { ref } = await setup(letters(3, 3), { onSelectionChange })
        select(ref, range(0, 1, 2, 1, "columns"))
        expect(onSelectionChange).toHaveBeenLastCalledWith([range(0, 1, 2, 1, "columns")])
    })
})

describe("selecting while the columns change", () => {
    const Host = ({
        sheet,
        pick,
    }: {
        sheet: React.RefObject<VoxSheetHandle | null>
        pick: string
    }) => {
        const [columns, setColumns] = useState(cols("A", "B", "C"))
        const [fetchRows] = useState(() => fromData(letters(3, 4)))
        const insert = () => {
            const choose = () => sheet.current!.setSelection([range(0, 1, 2, 1, "columns")])
            if (pick === "before") choose()
            setColumns(cols("A", "new", "B", "C"))
            if (pick === "after") choose()
        }
        return (
            <>
                <button onClick={insert}>insert</button>
                <VoxSheet ref={sheet} columns={columns} totalRows={3} fetchRows={fetchRows} />
            </>
        )
    }
    const run = async (pick: string) => {
        const sheet = createRef<VoxSheetHandle>()
        render(<Host sheet={sheet} pick={pick} />)
        await waitFor(() => expect(sheet.current?.getCellValue(0, 0)).not.toBeUndefined())
        // 列の変更とは別に決めた選択は、これまでどおり列名で追従する。
        act(() => sheet.current!.setSelection([range(0, 2, 2, 2, "columns")]))
        fireEvent.click(screen.getByText("insert"))
        return sheet.current!
    }

    it.each(["before", "after"])("keeps what the host chose %s the change", async (pick) => {
        const sheet = await run(pick)
        expect(sheet.getSelection()).toEqual([range(0, 1, 2, 1, "columns")])
        expect(sheet.getActiveCell()).toEqual({ row: 0, col: 1 })
    })

    it("follows the names when the host chose nothing", async () => {
        const sheet = await run("none")
        expect(sheet.getSelection()).toEqual([range(0, 3, 2, 3, "columns")])
        expect(sheet.getActiveCell()).toEqual({ row: 0, col: 3 })
    })
})

describe("editing from the handle", () => {
    const input = () => document.querySelector(".vox-cell-input") as HTMLInputElement
    const type = (value: string) => fireEvent.change(input(), { target: { value } })

    it("commits the open editor, and reports a rejected value", async () => {
        const { ref } = await setup(letters(2, 2), {
            columns: [{ name: "A", validate: (v) => v !== "bad" }, { name: "B" }],
            platform: { notify: () => "id" },
        })
        const commit = () => {
            let done: boolean | undefined
            act(() => void (done = ref.current.commitEdit()))
            return done
        }
        expect(ref.current.isEditing()).toBe(false)
        expect(commit()).toBe(true)
        act(() => ref.current.startEdit(0, 0))
        expect(ref.current.isEditing()).toBe(true)
        type("bad")
        expect(commit()).toBe(false)
        expect(ref.current.isEditing()).toBe(true)
        type("good")
        expect(commit()).toBe(true)
        expect(ref.current.isEditing()).toBe(false)
        expect(ref.current.getLocalEdits()).toMatchObject([{ row: 0, col: 0, newValue: "good" }])
    })

    it("edits a header, keeping what was typed in a cell", async () => {
        const onColumnRename = vi.fn()
        const { ref, update } = await setup(letters(2, 2))
        act(() => ref.current.startHeaderEdit(1))
        expect(ref.current.isEditing()).toBe(false)
        update({ onColumnRename })
        act(() => ref.current.startEdit(0, 0))
        type("typed")
        act(() => ref.current.startHeaderEdit(1))
        expect(ref.current.getLocalEdits()).toMatchObject([{ newValue: "typed" }])
        expect(input()).toHaveValue("C1")
        expect(input()).toHaveFocus()
        type("Renamed")
        act(() => void ref.current.commitEdit())
        expect(onColumnRename.mock.calls).toEqual([[1, "Renamed"]])
        expect(ref.current.isEditing()).toBe(false)
    })

    it("counts an IME composition on a cell as editing that cannot be committed", async () => {
        const { ref, cell, container } = await setup(letters(2, 2))
        click(cell(0, 0))
        const proxy = container.querySelector(".vox-body .vox-ime-proxy")!
        fireEvent.compositionStart(proxy)
        expect(ref.current.isEditing()).toBe(true)
        expect(ref.current.commitEdit()).toBe(false)
        fireEvent.compositionEnd(proxy)
        expect(ref.current.isEditing()).toBe(false)
    })
})
