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

You own the data and the sort / filter / search state. The grid owns scrolling, selection, editing and the keyboard.

```tsx
import { useCallback, useState } from "react"
import { VoxSheet } from "@lembryo/voxsheet"
import type { Column, FetchResult, Query, SortSpec } from "@lembryo/voxsheet"
import "@lembryo/voxsheet/styles.css"

// Keep the columns outside the component, or in state.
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

    // Called whenever the grid needs more rows.
    const fetchRows = useCallback(
        async (query: Query, signal: AbortSignal): Promise<FetchResult> => {
            const res = await fetch("/api/rows", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(query),
                signal,
            })
            if (!res.ok) throw new Error("Failed to load rows")
            const json: FetchResult = await res.json()
            if (typeof json.total === "number") setTotal(json.total)
            return json
        },
        [],
    )

    return (
        // The grid fills its parent, so the parent needs a height.
        <div style={{ height: 600 }}>
            <VoxSheet
                aria-label="Employees"
                columns={columns}
                totalRows={total}
                fetchRows={fetchRows}
                sort={sort}
                onSortChange={setSort}
            />
        </div>
    )
}
```

## Loading rows

Your `fetchRows` receives a query and returns the rows.

```ts
type Query = {
    offset: number
    limit: number
    sort: SortSpec[] // the first one matters most
    filters: FilterSpec[] // a row must match all of them
    search?: string
}

type FetchResult = {
    data: CellValue[][] // cells in the same order as `columns`
    ids: (string | number)[] // row ids, for saving
    ordinals: (number | null)[] // row numbers shown on the left
    total?: number // number of rows after filtering
}

type CellValue = string | number | boolean | null
```

- Wrap `fetchRows` in `useCallback`. A new function on every render slows loading down.
- Throw when a request fails. The grid shows a retry button.
- Pass `totalRows={0}` if you don't know the count yet. `total` takes over once it arrives.
- When your own conditions change, change `queryKey`. To reload right away, call `invalidate()`.

## Columns

Only `name` is required.

| option                         | what it does                                                        |
| ------------------------------ | ------------------------------------------------------------------- |
| `name`                         | the header and identifier; must be unique                           |
| `type`                         | `"string"` (default), `"number"`, `"date"`, `"boolean"`, `"select"` |
| `width` / `align`              | width in px, and text alignment                                     |
| `format`                       | `Intl` options, or a function that returns the text                 |
| `editable`                     | `false`, or a function that decides per row                         |
| `validate`                     | return `false` or a message to reject the input                     |
| `options`                      | choices of a `select` column                                        |
| `wrap`                         | wrap long text; the row height stays the same                       |
| `sortModes`, `defaultSortMode` | let the user choose how to sort, such as text or numeric            |

- Text that does not fit the type is kept as text, not thrown away.
- Dates are strings such as `"2024-01-31"`, or epoch milliseconds.
- `validate` runs only when the user finishes typing. Paste and autofill skip it, so check again before saving.

[More about columns](https://lembryo.github.io/voxsheet/en/#column)

## Props

| prop                                   | what it does                                       |
| -------------------------------------- | -------------------------------------------------- |
| `columns`, `totalRows`, `fetchRows`    | required                                           |
| `sort`, `filters`, `search`            | your current conditions                            |
| `queryKey`                             | change it to reload                                |
| `readOnly`                             | no editing; copy, sort and filter still work       |
| `frozenRows`, `frozenColumns`          | keep the first rows / columns in view              |
| `theme`                                | `"system"` (default), `"light"` or `"dark"`        |
| `density`, `rowHeight`                 | row height; normal is 28 px                        |
| `zoom`                                 | 0.5 to 2                                           |
| `showColumnLetters`                    | show A, B, C… above the names                      |
| `searchHighlights`, `currentSearchHit` | cells to highlight                                 |
| `cutRange`                             | dashed outline around a range being cut            |
| `defaultColumnWidth`                   | 120 px unless you change it                        |
| `rowHeaderWidth`, `autoRowHeaderWidth` | width of the row numbers; automatic by default     |
| `renderLoading`, `renderEmpty`         | replace the loading / empty display                |
| `labels`, `icons`, `contextMenuItems`  | change the wording, icons and right-click menu     |
| `platform`                             | replace copy, notifications, confirm and file save |
| `aria-label`, `aria-labelledby`        | name the grid for screen readers                   |
| `className`, `style`                   | passed to the root element                         |

[All props](https://lembryo.github.io/voxsheet/en/#props-data)

## Events

**Buttons and menu items appear only when you pass their event.** The grid asks, and you change the data.

| to allow                 | pass                                                                |
| ------------------------ | ------------------------------------------------------------------- |
| sorting and filtering    | `onSortChange`, `onFilterButtonClick`                               |
| renaming columns         | `onColumnRename`                                                    |
| adding, removing columns | `onAddColumn`, `onInsertColumn`, `onDeleteColumns`, `onHideColumns` |
| adding, removing rows    | `onAppendRow`, `onInsertRow`, `onDeleteRows`                        |
| dragging                 | `onColumnReorder` or `onColumnsMove`, `onRowsMove`, `onRangeMove`   |
| your own cut             | `onCut`, `onCutCancel`                                              |
| Ctrl+wheel zoom          | `onZoomChange`                                                      |

| to know about     | pass                                                          |
| ----------------- | ------------------------------------------------------------- |
| edits             | `onCellChange`, `onDirtyChange`, `onAutoFill`                 |
| the selection     | `onSelectionChange`, `onActiveCellChange`, `onSelectionStats` |
| column widths     | `onColumnResize`                                              |
| keys and failures | `onCellKeyDown`, `onError`                                    |

[Arguments and details](https://lembryo.github.io/voxsheet/en/#props-events) ·
[Moving rows and ranges](https://lembryo.github.io/voxsheet/en/#move) ·
[Cut that waits for the paste](https://lembryo.github.io/voxsheet/en/#deferred-cut)

## Saving edits

Edits stay in the grid until you save them.

```ts
const save = async () => {
    const edits = ref.current!.getLocalEdits()
    // Edits hold row positions. getRowId turns them into ids.
    await saveToServer(edits.map((e) => ({ id: ref.current!.getRowId(e.row), ...e })))
    ref.current!.clearLocalEdits(edits) // keeps what was typed while saving
    ref.current!.invalidate() // load the saved values
}
```

- `getRowId` knows only loaded rows. If edits may be far apart, keep the ids from `fetchRows` yourself.
- **Changing the sort, filters, search or column order discards unsaved edits.** They are stored by position. Ask the
  user first.
- If saving can change the row order, set `readOnly` while you save.

The `ref` can also scroll, select, read values, start editing and undo.
[All methods](https://lembryo.github.io/voxsheet/en/#handle)

## Keyboard and mouse

Most keys work as in Excel. On a Mac, Cmd works as well as Ctrl.

| key                        | action                                    |
| -------------------------- | ----------------------------------------- |
| Arrows, Tab, Enter         | move; add Shift to extend or go back      |
| Ctrl+Arrow                 | edge of the data                          |
| Type, F2, double-click     | edit                                      |
| Ctrl+Enter                 | put the same value in every selected cell |
| Delete                     | clear                                     |
| Ctrl+D / Ctrl+R            | fill down / right                         |
| Ctrl+C / X / V, Ctrl+Z / Y | copy, cut, paste, undo, redo              |
| Ctrl+click                 | add a range, or remove it                 |
| Shift+click a sort button  | sort by one more column                   |
| Menu key, Shift+F10        | open the right-click menu                 |

[All keys](https://lembryo.github.io/voxsheet/en/#keyboard)

## Copy, paste and export

- Copy takes the **raw values**, so `$99,000` is copied as `99000`.
- Rows that are not loaded yet are fetched first.
- When a paste needs more rows, the grid calls `onAppendRow` and waits up to 5 seconds. Add the rows, then call
  `invalidate()`.
- The right-click menu saves the selection as CSV. A value that starts with `=` runs as a formula in Excel, so take care
  with data from people you do not trust.
- Paste, cut, Delete and autofill stop at 100,000 cells. Copy and export stop at 1,000,000.

[More](https://lembryo.github.io/voxsheet/en/#copy-paste)

## Styling

Set CSS variables on `.vox-sheet`, **not** on `:root`, after importing the grid's CSS.

```css
.vox-sheet {
    --vox-cell-padding-x: 8px;
    --vox-header-font-weight: 700;
}
```

Set the row height with props, not CSS. Scrolling depends on it.

[Variables, dark mode and classes](https://lembryo.github.io/voxsheet/en/#styling)

## Limitations

- All columns are drawn. Keep them to about 30.
- Every row has the same height.
- Touch can scroll, but not select or fill.
- There are no custom cell renderers, custom editors or right-to-left layout yet.

## License

MIT
