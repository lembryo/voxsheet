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
- **Plain DOM, not canvas.** CSS works, screen readers work, `Ctrl+F` works.
- **TypeScript-first**, no CSS framework, `react` / `react-dom` as peer dependencies.

Several of these are paid features elsewhere:

| Feature                | voxsheet | Representative alternatives                       |
|------------------------|----------|---------------------------------------------------|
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
    ids: number[] // stable row id; the grid doesn't use it — keep your own row → id map for saving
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
    name: string // identifier and header label
    type?: "string" | "number" | "date" | "boolean" | "select"
    align?: "left" | "right" | "center" // defaults derived from type
    width?: number
    format?: ColumnFormat // Intl options or a function
    editable?: boolean | ((ctx: { row: number }) => boolean)
    validate?: (value: CellValue, ctx: { row: number }) => boolean | string
    sortModes?: { id: string; label: string }[] // adds a ▾ picker, e.g. text vs numeric
    defaultSortMode?: string
    options?: { value: CellValue; label?: string }[] // choices for type "select"
    wrap?: boolean // wrap long text and show line breaks (row height stays fixed)
}
```

`type` drives formatting, alignment, the editor and how typed or pasted text is parsed (numbers ignore `,`; booleans
accept `true/1/yes/y/✓` and `false/0/no/n`; text that can't be converted is kept as a string). `validate` returning
`false` or a message rejects the input and keeps the editor open so it can be corrected. It runs only when the cell
editor commits — paste, autofill, Ctrl+D / R, Delete and the Space toggle skip it, so validate again before saving.

`readOnly` on the grid always wins over `editable`. A width the user dragged wins over later `width` changes.

A function `format` is also called for `null` (including rows still loading). `Intl` formats use the browser's locale;
date-only ISO strings are read as UTC, so add `timeZone: "UTC"` to date options to avoid off-by-one days.

**Select columns.** With `type: "select"` and `options`, the cell shows the matching `label`, editing opens a dropdown,
and pasted text is resolved back to option values (by value, not by label). What travels over the wire is still a plain
`CellValue`.

**Wrapped text.** `wrap: true` wraps text inside the cell; raise `rowHeight` to show more lines. Text columns get a
multi-line editor where Alt+Enter inserts a line break.

**Sort modes.** Some columns can be ordered as text or as numbers. Declare `sortModes` and the chosen id rides along on
`SortSpec.mode` — your backend decides what it means.

## Key props

| prop                            | type                                     | notes                                                           |
|---------------------------------|------------------------------------------|-----------------------------------------------------------------|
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
| `labels` / `icons` / `platform` | partial overrides                        | wording, icons, clipboard / notify / confirm / save             |

### Callbacks

A button only appears when its callback is provided — the sort button needs `onSortChange`, the filter button needs
`onFilterButtonClick`, the add-column button needs `onAddColumn`, header renaming (double-click) needs `onColumnRename`,
header dragging needs `onColumnReorder`, and the context menu's insert / delete row items need `onInsertRow` /
`onDeleteRows`. Column resizing always works. In `readOnly`, header actions stay; the fill handle, paste, cut, clearing,
undo / redo and the row items go away.

Right-clicking a column header opens a menu with sort (`onSortChange`), filter (`onFilterButtonClick`), insert
(`onInsertColumn`), delete (`onDeleteColumns`) and hide (`onHideColumns`). Insert and delete are left out in `readOnly`;
with none of these callbacks the browser's own menu is shown.

`onSortChange`, `onFilterButtonClick(col, anchorRect)`, `onColumnResize`, `onColumnRename`, `onColumnReorder(from, to)`,
`onAddColumn`, `onInsertColumn(atCol, "left" | "right")`, `onDeleteColumns(cols)`, `onHideColumns(cols)`,
`onZoomChange(zoom)`, `onActiveCellChange(cell)`, `onCellChange`, `onDirtyChange`, `onAppendRow(atRow, count?)`, `onInsertRow`, `onDeleteRows`,
`onAutoFill`, `onSelectionChange`, `onSelectionStats`, `onCellKeyDown`, `onError`.

Column order stays yours: `onColumnReorder` tells you a header was dragged, and you reorder `columns` (and the cells
each row returns). `onAddColumn` always receives `columns.length` (append).

`onAutoFill` receives `{ sourceRange, direction, toEnd, copy? }`. A drag fills the cells (never past the last row) and
then reports `toEnd: false`; double-clicking the fill handle fills nothing and reports `direction: "down"`,
`toEnd: true`, so you can fill to the end on the server.

In `number` and `date` columns, two or more evenly spaced cells are continued (`1, 2` → `3, 4`;
the same day of each month continues by month). A single cell, uneven steps (`1, 2, 4`) and other types repeat the
source. Holding Ctrl (Cmd on Mac) always repeats
and reports `copy: true`. `fillSeries(source, count, type, { copy })` applies the same rule in your own code; pass the
source reversed when filling up or left.

`onCellChange` also fires on undo / redo; its `oldValue` is the value before the cell was first edited.

`onError` reports `phase: "fetch"` and `"clipboard"` (copy, paste, CSV export) failures. `"commit"` is part of the
type but never emitted by the grid — saving is your code.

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
    startEdit(row, col): void // no-op on non-editable cells
    getLocalEdits(): CellEdit[] // uncommitted edits
    clearLocalEdits(): void // after a successful save (also clears undo history)
    undo(): void
    redo(): void
    invalidate(): void // drop the cache and refetch (keeps uncommitted edits)
}
```

For a name box or formula bar, read `getActiveCell()` and `getCellValue()` in both `onActiveCellChange` and
`onSelectionStats` (the latter also fires when rows arrive or are edited). `columnLetters(col)` turns a column index into
`A`, `B`, … `AA`.

## Editing and saving

Edits are collected in the grid (`onCellChange` / `onDirtyChange`; edited cells are not tinted by default). To save,
read `getLocalEdits()`, map each `row` to a real id using the `ids` you received from `fetchRows`, persist, then call
`clearLocalEdits()`.

Two things to know:

- Changing `sort` / `filters` / `search` / `queryKey`, or the column names or their order, **discards uncommitted
  edits and closes the editor**, because edits are addressed by position. Changing a column's type, format or width
  does not. Confirm with the user before applying such a change. Your own row → id map goes stale at the same moment.
- Edits on rows that were never fetched have no known previous value: undo removes the edit (revealing whatever the
  server returns) instead of writing `null`, and `getLocalEdits()` reports `oldValue: null` for them.

## Keyboard

Arrows / Tab / Enter to move (Shift+Tab goes left), Home / End, PageUp / PageDown, Ctrl+Home / End, F2, double-click or
just start typing to edit (IME input included; on select / boolean cells typing opens the dropdown), Enter / Tab to
commit, Esc to cancel, Delete clears the selection, Backspace empties the cell and opens the editor, Space toggles
booleans, Ctrl+arrow to jump to the edge of the data (straight to the end of the sheet once it meets rows that are not
loaded), Ctrl+Space / Shift+Space for the whole column / row, Ctrl+D / Ctrl+R to fill down / right, Ctrl+Enter while
editing to fill the selection, Ctrl+; for today's date, `Ctrl+A/C/X/V`, `Ctrl+Z/Y` (and `Ctrl+Shift+Z`), Shift+arrows or Shift+click to extend, Ctrl+click for extra
ranges. With a range selected, Enter / Tab walk inside it (Shift goes backwards). Enter on the last row calls `onAppendRow(totalRows, 1)`. Clicking a row number, a column header or the corner
selects whole rows, columns or everything. Dragging a selection or the fill handle auto-scrolls at the edges. In
`readOnly`, copy, select-all and navigation stay available.

A plain click on the sort button sorts by that column alone (asc → desc → none); **Shift+click** builds a multi-column
sort.

## Copy, paste and export

- Copy writes **raw values** as TSV, so pasting back never turns a formatted number into text. Rows that are not loaded
  yet are fetched first. Copy and CSV export ask for confirmation above 100 000 cells and stop above 1 000 000.
- Several ranges are copied together only when they share the same rows or the same columns; otherwise only the last
  range is copied.
- Paste, cut, Delete and autofill refuse to touch more than 100 000 cells at once (`labels.selectionTooLarge`).
- Cut clears the cells only after the clipboard write succeeded.
- Paste anchors at the top-left of the selection and tiles the clipboard data when the selection is an exact multiple
  of it.
- **A paste that runs past the last row asks for more rows.** The grid calls `onAppendRow(atRow, count)` and waits (up
  to 5 s) for the row count to grow, then pastes the rest. In your handler: create the rows, raise the count **without
  changing `queryKey`**, and call `invalidate()` (the grid keeps using the last `FetchResult.total` until it
  refetches). Whatever still does not fit — or everything past the end when there is no `onAppendRow` — is skipped and
  reported with `labels.pasteClipped`.
- The context menu can export the selection as CSV (`selection.csv`) through `platform.saveFile`. Its Paste entry is
  disabled where the browser cannot read the clipboard (`Ctrl+V` still works).
- A custom `platform.notify` must return an id, and treat a call with the same `opts.id` as an update: the grid closes
  its "Preparing data…" toast with `notify("success", "", { id, durationMs: 1 })`.

## Styling

Self-contained styles under `vox-` classes and `--vox-*` variables; import `@lembryo/voxsheet/styles.css` and override
what you need. Dark mode follows `prefers-color-scheme` and can be forced with the `theme` prop.

The variables live on the `.vox-sheet` root, **not** on `:root` — scope your overrides accordingly:

```css
.vox-sheet {
    --vox-cell-padding-x: 8px;
    --vox-header-font-weight: 700;
}
```

Row height, font size and the row-number width are **not** stylesheet variables you can override: the grid writes
`--vox-row-height`, `--vox-font-size` and `--vox-row-header-width` inline from `rowHeight` / `density` /
`rowHeaderWidth`, because virtual scrolling depends on them. Use those props (or the `style` prop for a custom font
size).

Color variables are redefined for dark mode. `theme="light"` / `"dark"` set `data-vox-theme` on the root; with
`"system"` there is no attribute and dark mode comes from `prefers-color-scheme`. To restyle dark mode in both cases,
load your CSS after voxsheet's and repeat the overrides under `.vox-sheet[data-vox-theme="dark"]` **and**
`@media (prefers-color-scheme: dark) { .vox-sheet:not([data-vox-theme="light"]) { … } }`.

Edited cells are not tinted by default. Set `--vox-color-dirty-bg` (per theme if you like) to highlight them, e.g.
`rgba(212, 167, 44, 0.18)` on light and `rgba(187, 128, 9, 0.25)` on dark.

The built-in toasts and confirm dialog are added to `document.body`, outside `.vox-sheet`. The dialog follows the
theme; toasts use fixed colors.

## Limitations

Rows are virtualized, columns are not — keep the column count moderate. Browsers cap the height of an element, so very
tall sheets cannot be scrolled to the end: in Chrome (about 33.5 million px) that is roughly 1.19 million rows at 28px,
or 590,000 at `zoom={2}`. RTL layout, custom cell renderers, custom
editors and a configurable context menu are not available yet. A few built-in strings are English-only and not covered
by `labels`: the "Invalid value" message when `validate` returns `false` (return a message string instead), the header
button tooltips, and the `true` / `false` choices of boolean editors. The default wording is exported as
`DEFAULT_LABELS`, and the built-in icons as `DEFAULT_ICONS`.

## License

MIT
