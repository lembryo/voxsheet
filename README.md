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

Keep `fetchRows` stable (wrap it in `useCallback`) — a new function on every render triggers unnecessary fetches.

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
    ids: number[] // stable row id, used when committing edits
    ordinals: (number | null)[] // row number in the left gutter; null renders it blank
    total?: number // count after filtering; keeps the scrollbar honest
}

type FetchRowsFn = (query: Query, signal: AbortSignal) => Promise<FetchResult>
```

Pass `totalRows={0}` if you don't know the count yet: the grid fetches the first chunk and takes the count from
`FetchResult.total`.

The row-number gutter sizes itself to the largest row number, so `"1,000,000"` is never clipped. Set `rowHeaderWidth`
to fix the width, or `autoRowHeaderWidth={false}` for a plain 52px.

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
}
```

`type` drives formatting, alignment, the editor, comparison and how pasted text is parsed. `validate` returning `false`
or a message rejects the input and keeps the editor open so it can be corrected.

**Select columns.** With `type: "select"` and `options`, the cell shows the matching `label`, editing opens a dropdown,
and pasted text is resolved back to option values. What travels over the wire is still a plain `CellValue`.

**Sort modes.** Some columns can be ordered as text or as numbers. Declare `sortModes` and the chosen id rides along on
`SortSpec.mode` — your backend decides what it means.

## Key props

| prop                            | type                                     | notes                                                      |
| ------------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| `columns`                       | `Column[]`                               | required                                                   |
| `totalRows`                     | `number`                                 | required; `0` when unknown                                 |
| `fetchRows`                     | `FetchRowsFn`                            | required                                                   |
| `sort` / `filters` / `search`   | controlled                               | reflected in the header, passed to `fetchRows`             |
| `queryKey`                      | `unknown`                                | change it when your own query inputs change                |
| `readOnly`                      | `boolean`                                | disables editing; copy, selection, sorting, filtering stay |
| `frozenRows` / `frozenColumns`  | `number`                                 | freeze the first N rows / columns                          |
| `density`                       | `"compact" \| "normal" \| "comfortable"` | row height and font size together                          |
| `rowHeight`                     | `number`                                 | overrides the density height                               |
| `theme`                         | `"light" \| "dark" \| "system"`          | sets `data-vox-theme`                                      |
| `labels` / `icons` / `platform` | partial overrides                        | wording, icons, clipboard / notify / confirm / save        |

### Callbacks

A button only appears when its callback is provided — the sort button needs `onSortChange`, the filter button needs
`onFilterButtonClick`, the add-column button needs `onAddColumn`, header renaming needs `onColumnRename`.

`onSortChange`, `onFilterButtonClick(col, anchorRect)`, `onColumnResize`, `onColumnRename`, `onColumnReorder(from, to)`,
`onAddColumn`, `onCellChange`, `onDirtyChange`, `onAppendRow(atRow, count?)`, `onInsertRow`, `onDeleteRows`,
`onAutoFill`, `onSelectionChange`, `onSelectionStats`, `onCellKeyDown`, `onError`.

Column order stays yours: `onColumnReorder` tells you a header was dragged, and you reorder `columns` (and the cells
each row returns).

### Imperative handle (`ref`)

```ts
type VoxSheetHandle = {
    scrollToRow(row): void
    scrollToCell(row, col): void
    focusCell(row, col): void
    getSelection(): Selection[]
    setSelection(sel: Selection[]): void
    startEdit(row, col): void
    getLocalEdits(): CellEdit[] // uncommitted edits
    clearLocalEdits(): void // after a successful save
    undo(): void
    redo(): void
    invalidate(): void // drop the cache and refetch
}
```

## Editing and saving

Edits are collected in the grid (`onCellChange` / `onDirtyChange`; edited cells are not tinted by default). To save,
read `getLocalEdits()`, map each `row` to a real id using the `ids` you received from `fetchRows`, persist, then call
`clearLocalEdits()`.

Two things to know:

- Changing `sort` / `filters` / `search` / `columns` / `queryKey` **discards uncommitted edits and closes the editor**,
  because edits are addressed by position. Confirm with the user before applying such a change. Your own row → id map
  goes stale at the same moment.
- Edits on rows that were never fetched have no known previous value: undo removes the edit (revealing whatever the
  server returns) instead of writing `null`, and `getLocalEdits()` reports `oldValue: null` for them.

## Keyboard

Arrows / Tab / Enter to move, Home / End, PageUp / PageDown, Ctrl+Home / End, F2 or just start typing to edit (IME
input included), Delete clears the selection, Backspace empties the cell and opens the editor, Space toggles booleans,
`Ctrl+A/C/X/V`, `Ctrl+Z/Y` (and `Ctrl+Shift+Z`), Shift+arrows or Shift+click to extend, Ctrl+click for extra ranges.
Dragging a selection or the fill handle auto-scrolls at the edges. In `readOnly`, copy, select-all and navigation stay
available.

A plain click on the sort button sorts by that column alone (asc → desc → none); **Shift+click** builds a multi-column
sort.

## Copy, paste and export

- Copy writes **raw values** as TSV, so pasting back never turns a formatted number into text. Rows that are not loaded
  yet are fetched first (with a confirmation above 100 000 cells).
- Cut clears the cells only after the clipboard write succeeded.
- Paste anchors at the top-left of the selection and tiles the clipboard data when the selection is an exact multiple
  of it.
- **A paste that runs past the last row asks for more rows.** The grid calls `onAppendRow(atRow, count)` and waits (up
  to 5 s) for the row count to grow, then pastes the rest. In your handler: create the rows, raise the count **without
  changing `queryKey`**, and call `invalidate()`. Whatever still does not fit is skipped and reported.
- The context menu can export the selection as CSV through `platform.saveFile`. Its Paste entry is disabled where the
  browser cannot read the clipboard (`Ctrl+V` still works).

## Styling

Self-contained styles under `vox-` classes and `--vox-*` variables; import `@lembryo/voxsheet/styles.css` and override
what you need. Dark mode follows `prefers-color-scheme` and can be forced with the `theme` prop.

The variables live on the `.vox-sheet` root, **not** on `:root` — scope your overrides accordingly:

```css
.vox-sheet {
    --vox-row-height: 32px;
    --vox-color-accent: #06c755;
}
```

Edited cells are not tinted by default. Set `--vox-color-dirty-bg` (per theme if you like) to highlight them, e.g.
`rgba(212, 167, 44, 0.18)` on light and `rgba(187, 128, 9, 0.25)` on dark.

## Limitations

Rows are virtualized, columns are not — keep the column count moderate. RTL layout, custom cell renderers and a
configurable context menu are not available yet.

## License

MIT
