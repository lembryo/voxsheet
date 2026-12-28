# @lembryo/voxsheet

A virtual-scrolling **React spreadsheet / data grid** for millions of rows.

[![npm version](https://img.shields.io/npm/v/@lembryo/voxsheet.svg)](https://www.npmjs.com/package/@lembryo/voxsheet)
[![npm downloads](https://img.shields.io/npm/dm/@lembryo/voxsheet.svg)](https://www.npmjs.com/package/@lembryo/voxsheet)
[![bundle size](https://img.shields.io/bundlephobia/minzip/@lembryo/voxsheet.svg)](https://bundlephobia.com/package/@lembryo/voxsheet)
[![types](https://img.shields.io/npm/types/@lembryo/voxsheet.svg)](https://www.npmjs.com/package/@lembryo/voxsheet)
[![license](https://img.shields.io/npm/l/@lembryo/voxsheet.svg)](./LICENSE)

Only the visible rows are fetched and rendered, so a million-row table stays smooth. Excel-like selection, editing,
autofill, clipboard and column resizing are built in, while sorting, filtering and searching are delegated to your
backend.

[📖 Documentation](https://lembryo.github.io/voxsheet/) ·
[▶ Live demo](https://lembryo.github.io/voxsheet/demo/) ·
[npm](https://www.npmjs.com/package/@lembryo/voxsheet)

## Why voxsheet?

- **Excel-like editing, for free.** Fill handle, multi-range selection, copy & paste, undo/redo, column resizing.
- **Server-driven by design.** `fetchRows` hands you a window of rows to load; sorting and filtering happen where your
  data lives.
- **Plain DOM, not canvas.** CSS works, screen readers work, `Ctrl+F` finds text in the rows on screen.
- **TypeScript-first**, no CSS framework, `react` / `react-dom` as peer dependencies.

Several of these are paid features elsewhere:

| Feature                | voxsheet | Representative alternatives                       |
| ---------------------- | -------- | ------------------------------------------------- |
| Autofill (fill handle) | included | AG Grid: Enterprise (paid); MUI X: Premium (paid) |
| Multi-range selection  | included | AG Grid: Enterprise (paid)                        |
| Server-driven data     | included | AG Grid: Enterprise (Server-Side Row Model)       |
| License                | MIT      | Handsontable: paid for commercial use             |

For breadth (row grouping, pivoting) and maturity, established grids such as AG Grid lead. voxsheet is for "React,
free, Excel-like editing, server-driven, done simply". Licenses change — check current terms before you decide.

## Install

```bash
npm install @lembryo/voxsheet
```

```tsx
import { VoxSheet } from "@lembryo/voxsheet"
import "@lembryo/voxsheet/styles.css"
```

## Quick start

You own the data (`fetchRows`) and the query state (`sort` / `filters` / `search`). The grid owns the viewport,
selection, edit buffer and keyboard.

```tsx
import { useCallback, useState } from "react"
import { VoxSheet } from "@lembryo/voxsheet"
import type { Column, FetchResult, Query, SortSpec } from "@lembryo/voxsheet"
import "@lembryo/voxsheet/styles.css"

const columns: Column[] = [
    { name: "id", type: "number" },
    { name: "name", type: "string" },
    {
        name: "salary",
        type: "number",
        format: { kind: "number", options: { style: "currency", currency: "USD" } },
    },
    { name: "joinedAt", type: "date" },
]

export function App() {
    const [sort, setSort] = useState<SortSpec[]>([])
    const [total, setTotal] = useState(0)

    // Called with a Query (offset/limit plus your sort/filters/search) and an
    // AbortSignal the grid uses to cancel requests it no longer needs.
    const fetchRows = useCallback(
        async (query: Query, signal: AbortSignal): Promise<FetchResult> => {
            const res = await fetch("/api/rows", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(query),
                signal,
            })
            const json: FetchResult = await res.json()
            if (typeof json.total === "number") setTotal(json.total)
            return json
        },
        [],
    )

    return (
        <VoxSheet
            columns={columns}
            totalRows={total}
            fetchRows={fetchRows}
            sort={sort}
            onSortChange={setSort}
        />
    )
}
```

Keep `fetchRows` stable (wrap it in `useCallback`) — a new function on every render restarts the fetch delay and can
hold loading back. A new `fetchRows` does **not** drop the cache: when your own query inputs change, change `queryKey`
(or call `invalidate()`).

The grid fills its parent (`height: 100%`), so give the parent a height.

## Data contract

```ts
type CellValue = string | number | boolean | null

type Query = {
    offset: number
    limit: number
    sort: SortSpec[] // array order = priority
    filters: FilterSpec[] // AND-combined
    search?: string
}

type FetchResult = {
    data: CellValue[][] // data[i][j] = row i, column j (same order as `columns`)
    ids: (string | number)[] // stable row id; read it back with the handle's getRowId(row)
    ordinals: (number | null)[] // row number in the left gutter; null renders it blank
    total?: number // count after filtering; keeps the scrollbar honest
}

type FetchRowsFn = (query: Query, signal: AbortSignal) => Promise<FetchResult>
```

Pass `totalRows={0}` if you don't know the count yet: the grid fetches the first chunk and takes the count from
`FetchResult.total`. Once a response carries `total`, it wins over the prop until the next query change or
`invalidate()`.

The row-number gutter sizes itself to the digits of the `totalRows` prop (52–120px), so `"1,000,000"` is never clipped.
Set `rowHeaderWidth` to fix the width, or `autoRowHeaderWidth={false}` for a plain 52px.

## Columns

```ts
type Column = {
    name: string // identifier and header label; must be unique
    type?: "string" | "number" | "date" | "boolean" | "select"
    align?: "left" | "right" | "center" // default depends on type
    width?: number
    format?: ColumnFormat // Intl options or a function
    editable?: boolean | ((ctx: { row: number }) => boolean)
    validate?: (value: CellValue, ctx: { row: number }) => boolean | string
    sortModes?: { id: string; label: string }[] // adds a ▾ picker, e.g. text vs numeric
    defaultSortMode?: string
    options?: { value: CellValue; label?: string }[] // choices for type "select"
    wrap?: boolean // wrap long text (row height stays fixed)
}
```

- **Types.** `type` decides the formatting, alignment and editor, and how typed or pasted text is converted. Text that
  can't be converted is kept as a string.
    - Numbers accept thousands separators.
    - Booleans accept `true/1/yes/y/✓` and `false/0/no/n`.
- **Validation.** Return `false` or a message to reject the input. The editor stays open so it can be corrected.
  `validate` runs only when the cell editor commits. Paste, autofill, Ctrl+D / R, Delete and Space skip it, so check
  again before saving.
- **Read-only.** `readOnly` on the grid wins over `editable`.
- **Width.** A width the user dragged wins over later `width` changes.
- **Dates.** Date-only strings such as `"2024-01-31"` always show that date. Epoch milliseconds show the date in the
  user's time zone.
- **Formatting.** `Intl` formats use the browser's locale. A function is also called for `null`, including rows still
  loading.
- **Select.** The cell shows the option's `label`, but holds its `value`. Pasted text is matched by value, not by label.
- **Wrapped text.** Raise `rowHeight` to show more lines. In text columns, Alt+Enter inserts a line break.
- **Sort modes.** The chosen id arrives as `SortSpec.mode`. Your backend decides what it means.

## Key props

| prop                            | type                                     | notes                                                           |
| ------------------------------- | ---------------------------------------- | --------------------------------------------------------------- |
| `columns`                       | `Column[]`                               | required                                                        |
| `totalRows`                     | `number`                                 | required; `0` when unknown                                      |
| `fetchRows`                     | `FetchRowsFn`                            | required                                                        |
| `sort` / `filters` / `search`   | controlled                               | reflected in the header, passed to `fetchRows`                  |
| `queryKey`                      | `unknown`                                | change it when your own query inputs change (JSON-compared)     |
| `readOnly`                      | `boolean`                                | disables cell editing; copy, selection, sorting, filtering stay |
| `frozenRows` / `frozenColumns`  | `number`                                 | freeze the first N rows / columns                               |
| `density`                       | `"compact" \| "normal" \| "comfortable"` | row height / font size: 22/12, 28/13 (default), 34/15 px        |
| `rowHeight`                     | `number`                                 | overrides the density height (not the font size)                |
| `zoom`                          | `number`                                 | 0.5–2 (default 1); pair with `onZoomChange` for Ctrl+wheel      |
| `showColumnLetters`             | `boolean`                                | show A, B, C… above the column names                            |
| `theme`                         | `"light" \| "dark" \| "system"`          | `system` (default) follows the OS                               |
| `searchHighlights`              | `CellAddress[]`                          | cells to highlight                                              |
| `currentSearchHit`              | `CellAddress \| null`                    | the current search hit; scrolled into view when it changes      |
| `cutRange`                      | `Selection \| null`                      | dashed outline around a pending cut (see `onCut`)               |
| `defaultColumnWidth`            | `number`                                 | default 120 px                                                  |
| `renderLoading` / `renderEmpty` | `() => ReactNode`                        | replace the loading / empty display                             |
| `className` / `style`           | —                                        | passed to the root element                                      |
| `labels` / `icons` / `platform` | partial overrides                        | wording, icons, clipboard / notify / confirm / save             |
| `contextMenuItems`              | `(ctx, defaults) => MenuItem[]`          | change the right-click menus (see below)                        |

### Callbacks

**Buttons and menu items appear only when you pass their callback.** Column resizing always works.

Columns:

| callback                               | called when                                      |
| -------------------------------------- | ------------------------------------------------ |
| `onSortChange(sort)`                   | the sort changes                                 |
| `onFilterButtonClick(col, anchorRect)` | a filter button or menu item is chosen           |
| `onColumnResize(col, width)`           | a column is resized (repeatedly while dragging)  |
| `onColumnRename(col, name)`            | a header is renamed by double-click              |
| `onColumnReorder(from, to)`            | a header is dragged                              |
| `onColumnsMove(from, count, gap)`      | the same, but selected columns move together     |
| `onAddColumn(atCol)`                   | the + button is pressed; `atCol` is the end      |
| `onInsertColumn(atCol, pos)`           | "Insert column" is chosen; `"left"` or `"right"` |
| `onDeleteColumns(cols)`                | "Delete columns" is chosen                       |
| `onHideColumns(cols)`                  | "Hide columns" is chosen                         |

Rows and cells:

| callback                       | called when                                                   |
| ------------------------------ | ------------------------------------------------------------- |
| `onCellChange(edit)`           | a cell changes, including undo / redo                         |
| `onDirtyChange(hasChanges)`    | uncommitted edits appear or are gone                          |
| `onAppendRow(atRow, count)`    | more rows are needed (Enter on the last row, or a long paste) |
| `onInsertRow(atRow, pos)`      | "Insert row" is chosen; `"above"` or `"below"`                |
| `onDeleteRows(rows)`           | "Delete rows" is chosen                                       |
| `onRowsMove(from, count, gap)` | selected row numbers are dragged                              |
| `onRangeMove(from, to, copy)`  | the selection outline is dragged                              |
| `onCut(range)`                 | a cut is requested; the grid then leaves the work to you      |
| `onCutCancel()`                | Esc is pressed while `cutRange` is set                        |
| `onAutoFill(info)`             | the fill handle is dragged or double-clicked                  |

Everything else:

| callback                   | called when                                            |
| -------------------------- | ------------------------------------------------------ |
| `onSelectionChange(sel)`   | the selection changes                                  |
| `onActiveCellChange(cell)` | the active cell changes; `null` when there is none     |
| `onSelectionStats(stats)`  | the count, sum or average of the selection changes     |
| `onCellKeyDown(e, ctx)`    | a key is pressed; `preventDefault()` stops the default |
| `onZoomChange(zoom)`       | Ctrl+wheel is used                                     |
| `onError(err, { phase })`  | something fails (see below)                            |

Good to know:

- **You own the columns and rows.** The grid only asks. After a change, return each row's cells in the new column order.
- **`oldValue`** in `onCellChange` is the value before the cell was first edited.
- **`readOnly`** hides everything that changes data: the fill handle, paste, cut, undo / redo, and inserting or deleting
  rows and columns. Sorting, filtering, renaming, adding columns and `onColumnReorder` stay available. `onColumnsMove`,
  `onRowsMove`, `onRangeMove` and `onCut` do not.
- **`onError` phases**: `"fetch"`, `"clipboard"` (copy, paste, CSV export) and `"commit"` (`onAppendRow` failed). Saving
  is your code, so save failures are not reported.
- **Failed fetches** are not repeated while their rows stay on screen. The grid shows a retry button.

### Autofill

Dragging the fill handle fills the cells, then calls `onAutoFill`. It never goes past the last row.

- In `number` and `date` columns, two or more evenly spaced cells are continued (`1, 2` → `3, 4`). The same day of each
  month continues by month.
- Anything else repeats the source.
- Holding Ctrl (Cmd on Mac) always repeats, and reports `copy: true`.

Double-clicking the handle fills nothing. It only reports `toEnd: true` and `direction: "down"`, so you can fill to the
end on the server.

`fillSeries(source, count, type, { copy })` applies the same rule in your own code. Pass the source reversed when filling
up or left.

### Moving columns, rows and ranges

The grid shows where the drop will land and reports it. You move the data. Esc cancels a drag.

```tsx
const move = <T,>(items: T[], from: number, count: number, gap: number): T[] => {
    const next = [...items]
    const moved = next.splice(from, count)
    next.splice(gap > from ? gap - count : gap, 0, ...moved)
    return next
}

<VoxSheet onColumnsMove={(from, count, gap) => setColumns((c) => move(c, from, count, gap))} ... />
```

- `gap` counts positions **before** the move: `0` is the start, `columns.length` (or the row count) the end.
- Dragging the name of a selected column moves all of them. A column that is not selected moves alone.
- Dragging row numbers still selects rows. Only rows that are already selected move.
- `onRangeMove` gives the range and the cell its top-left lands on. It needs a single range.

### Cut that waits for the paste

By default a cut clears the cells as soon as the copy succeeded. To clear them on paste, as Excel does, pass `onCut`:

1. In `onCut(range)`, copy the values and put `range` in `cutRange`.
2. On paste, write the values, clear the source and set `cutRange` to `null`. Take over Ctrl+V with `onCellKeyDown` and
   `preventDefault()`, and the menu item with `contextMenuItems`.
3. In `onCutCancel`, set `cutRange` to `null`.

`onCut` is not called when several ranges are selected; the user is told instead.

### Context menu

`contextMenuItems` receives the built-in items and returns what to show. An empty array shows no menu.

```tsx
<VoxSheet
    contextMenuItems={(ctx, defaults) => [
        ...defaults.filter((item) => item === "separator" || item.key !== "exportCsv"),
        "separator",
        { key: "history", label: "Show history", onSelect: () => showHistory(ctx.row) },
    ]}
    ...
/>
```

- `ctx` has the `target` (`"cell"`, `"rowHeader"`, `"columnHeader"` or `"corner"`), `row`, `col` and `selections`.
- Keys of the built-in items:
    - cells and row numbers: `cut` `copy` `paste` `exportCsv` `insertRowAbove` `insertRowBelow` `deleteRows` `undo` `redo`
    - column headers: `sortAsc` `sortDesc` `sortClear` `filter` `insertColumnLeft` `insertColumnRight` `deleteColumns`
      `hideColumns`
- `shortcut` is only shown. Handle the key in `onCellKeyDown`.
- The function runs on every render while the menu is open. Do slow work, such as listing the selected rows, in
  `onSelect`.

### Imperative handle (`ref`)

```ts
type VoxSheetHandle = {
    scrollToRow(row): void
    scrollToCell(row, col): void
    focusCell(row, col): void // does not scroll; pair with scrollToCell
    getSelection(): Selection[]
    setSelection(sel: Selection[]): void
    getActiveCell(): CellAddress | null
    getCellValue(row, col): CellValue | undefined // raw value with local edits; undefined if not loaded
    getRowId(row): string | number | undefined // id from fetchRows; undefined if not loaded
    startEdit(row, col): void // no-op on non-editable cells
    startHeaderEdit(col): void // no-op without onColumnRename
    isEditing(): boolean // a cell or header is being edited, or an IME is composing
    commitEdit(): boolean // false if the value was rejected; true if nothing was being edited
    getLocalEdits(): CellEdit[] // uncommitted edits
    clearLocalEdits(): void // after a successful save (also clears undo history)
    undo(): void
    redo(): void
    invalidate(): void // drop the cache and refetch (keeps uncommitted edits)
}
```

A selection of whole rows, whole columns or everything carries `kind: "rows"`, `"columns"` or `"all"`. Without `kind` it
is a range of cells. When you change `columns`, you can call `setSelection` in the same event with the new positions.

For a name box or formula bar, read `getActiveCell()` and `getCellValue()` in both `onActiveCellChange` and
`onSelectionStats` (the latter also fires when rows arrive or are edited). `columnLetters(col)` turns a column index into
`A`, `B`, … `AA`.

## Editing and saving

Edits are kept in the grid until you save them:

1. Read `getLocalEdits()`.
2. Turn each `row` into a real id with `getRowId(row)`.
3. Save.
4. Call `clearLocalEdits()`.

`getRowId` only knows loaded rows. If edits may be far apart, keep the `ids` from `fetchRows` yourself.

**Uncommitted edits can be discarded.** Edits are stored by position, so they are dropped, and the editor closes, when
any of these change:

- `sort`, `filters`, `search` or `queryKey`
- the column names or their order

Ask the user before applying such a change, and drop your own row → id map too. Changing a column's type, format or width
is safe, and so is renaming a column from its header.

Also:

- Opening and closing an editor without changing the text writes nothing.
- Edits on rows that were never loaded report `oldValue: null`. Undo removes the edit instead of writing `null`.

## Keyboard and mouse

On a Mac, Cmd works as well as Ctrl.

**Move**

| key                   | action                                                       |
| --------------------- | ------------------------------------------------------------ |
| Arrows, Tab, Enter    | move (Shift+Tab goes left, Shift+Enter goes up)              |
| Home / End            | start / end of the row                                       |
| Ctrl+Home / End       | start / end of the sheet                                     |
| PageUp / PageDown     | one screen                                                   |
| Ctrl+Arrow            | edge of the data; end of the sheet if it meets unloaded rows |
| Enter on the last row | ask for a new row and move to it (needs `onAppendRow`)       |

**Select**

| key                            | action                         |
| ------------------------------ | ------------------------------ |
| Shift+Arrow, Shift+click, drag | extend the selection           |
| Ctrl+Shift+Arrow               | extend to the edge of the data |
| Ctrl+click                     | add another range              |
| Shift+Space / Ctrl+Space       | whole row / column             |
| Ctrl+A                         | everything                     |
| Enter / Tab in a range         | walk inside the range          |

**Edit**

| key                          | action                                    |
| ---------------------------- | ----------------------------------------- |
| Type, F2, double-click       | start editing (IME input works too)       |
| Enter / Tab                  | commit and move                           |
| Ctrl+Enter                   | put the same value in every selected cell |
| Esc                          | cancel                                    |
| Delete                       | clear the selection                       |
| Backspace                    | empty the cell and start editing          |
| Space                        | toggle a boolean                          |
| Ctrl+D / Ctrl+R              | fill down / right                         |
| Ctrl+;                       | today's date                              |
| Ctrl+C / X / V               | copy / cut / paste                        |
| Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z | undo, redo, redo                          |

- Typing on a select, boolean or date cell opens the editor with the current value.
- Tab at the end of a row leaves the grid. After tabbing in, press an arrow key to start.
- Click a row number, a column header or the corner to select whole rows, columns or everything.
- Drag selected column names, selected row numbers or the selection outline to move them (needs the callbacks).
- Click the sort button to sort by one column (asc → desc → none). **Shift+click** adds a column to the sort. The `▾`
  menu works the same way.

## Copy, paste and export

**Copy and cut**

- Copy writes **raw values**, so pasting back never turns a formatted number into text.
- Rows that are not loaded yet are fetched first.
- Several ranges are copied together only when they share the same rows or columns. Otherwise only the last one is copied.
- Cut clears the cells only after the copy succeeded. With `onCut`, clearing is up to you.

**Paste**

- Paste starts at the top-left of the selection. If the selection is an exact multiple of the data, the data is repeated.
- **If there are not enough rows, the grid asks for more.** It calls `onAppendRow(atRow, count)`, waits up to 5 seconds
  for the rows, then pastes the rest. In your handler:
    1. Create the rows and raise the count.
    2. Call `invalidate()`. Without it, the grid keeps using the last `total`.
    3. Do **not** change `queryKey`, or the pasted values may be lost.
- Whatever still does not fit is skipped, and the user is told.

If the row order changes while a cut or paste is waiting, nothing is written.

**CSV export** is in the context menu. It saves the selection as `selection.csv` (UTF-8 with BOM).

**Limits**

| action                       | limit                                             |
| ---------------------------- | ------------------------------------------------- |
| paste, cut, Delete, autofill | refused above 100 000 cells                       |
| copy, CSV export             | asks above 100 000 cells, refused above 1 000 000 |

**Custom platform**

- `platform.clipboard.writeText` must throw when it fails. Otherwise a cut would lose data.
- `platform.notify` must return an id, and update the message when called again with the same `opts.id`. The grid closes
  its "Preparing data…" message with `notify("success", "", { id, durationMs: 1 })`.

## Styling

Import `@lembryo/voxsheet/styles.css`, then override what you need **after** it. Classes start with `vox-` and variables
with `--vox-`.

Set the variables on `.vox-sheet`, **not** on `:root`:

```css
.vox-sheet {
    --vox-cell-padding-x: 8px;
    --vox-header-font-weight: 700;
}
```

**Dark mode** follows the OS. Force it with `theme="light"` or `"dark"`. To change colors in dark mode, write them twice:

```css
/* theme="dark" */
.vox-sheet[data-vox-theme="dark"] {
    --vox-color-accent: #7ee787;
}

/* the OS is dark */
@media (prefers-color-scheme: dark) {
    .vox-sheet:not([data-vox-theme="light"]) {
        --vox-color-accent: #7ee787;
    }
}
```

**Row height, font size and the row-number width** are set with props (`rowHeight`, `density`, `rowHeaderWidth`), not
CSS. Scrolling depends on them. For a custom font size, pass `--vox-font-size` through the `style` prop.

**Edited cells** have no color by default. Set `--vox-color-dirty-bg` to highlight them, for example
`rgba(212, 167, 44, 0.18)` on light and `rgba(187, 128, 9, 0.25)` on dark.

**Toasts and the confirm dialog** are added to `document.body`, so the variables above do not reach them. Override their
classes (`vox-toast`, `vox-modal`) instead.

## Limitations

- **Columns are not virtualized.** Keep the column count moderate.
- **Row height is fixed.** It does not grow with the content.
- **Very tall sheets** go past the browser's height limit. The last row stays reachable, but a small drag of the
  scrollbar moves further.
- **Touch** can scroll, but selecting and filling need a mouse.
- **Not available yet**: right-to-left layout, custom cell renderers, custom editors.
- `labels` does not cover the `true` / `false` choices of boolean editors.

The default wording and icons are exported as `DEFAULT_LABELS` and `DEFAULT_ICONS`.

## License

MIT
