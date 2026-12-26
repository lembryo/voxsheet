# @lembryo/voxsheet

## Unreleased

### Minor Changes

- **Column reordering no longer uses HTML5 drag and drop.** Headers are dragged with pointer events, so
  `onColumnReorder` also works where the webview does not deliver HTML5 drags (Tauri on Windows with its default
  `dragDropEnabled`). The marker now shows on the side where the column will land, and Esc cancels.
- **Active cell.** New `onActiveCellChange(cell)` and handle method `getActiveCell()`.
- **Read cell values.** New handle method `getCellValue(row, col)` returns the raw value with local edits applied, or
  `undefined` for rows that are not loaded.
- **More spreadsheet keys.** Ctrl+arrow (edge of the data; add Shift to extend), Ctrl+Space / Shift+Space (whole column /
  row), Ctrl+D / Ctrl+R (fill down / right), Ctrl+Enter (put the typed value into every selected cell), Ctrl+; (today's
  date), and Enter / Tab walk inside a selected range.
- **Series autofill.** Dragging the fill handle over two or more evenly spaced numbers or dates (`type: "number"` /
  `"date"`) continues the series. Everything else repeats as before; hold Ctrl to always repeat (`onAutoFill` then
  reports `copy: true`). The same rule is exported as `fillSeries`.
- **Column header context menu.** Sort, filter, insert, delete and hide. Items appear only when their callback is given:
  `onSortChange`, `onFilterButtonClick`, and the new `onInsertColumn`, `onDeleteColumns`, `onHideColumns`.
- **Column letters.** `showColumnLetters` shows A, B, C… above the names; `columnLetters(index)` is exported.
- **Zoom.** `zoom` (0.5–2) scales rows, columns and text together; `onZoomChange` receives Ctrl+wheel requests.
  Changing `zoom`, `density` or `rowHeight` now keeps the top row in place.
- **Wrapped cells.** `Column.wrap` wraps long text and shows line breaks. Text columns get a multi-line editor
  (Alt+Enter inserts a line break). Row height does not change.
- **A thicker line marks the edge of frozen columns**, like the one below frozen rows.

### Behavior changes to be aware of

- Dragging the fill handle over evenly spaced numbers or dates used to repeat them; it now continues the series.
- Shift+arrow moves only the end of the range. The active cell stays where the selection started, so a following
  Shift+click extends from there too.
- With several cells selected, Enter / Tab stay inside the range instead of collapsing it. Shift+Enter moves up.
- `setSelection()` moves the active cell to the start of the last range when it would otherwise be left outside.
- Hosts that pass `onSortChange` or `onFilterButtonClick` get the new header menu instead of the browser's.

### Fixes

- Right-clicking inside a selected range (or selected rows) no longer collapses it to the clicked cell, so the context
  menu acts on the whole range.

## 1.3.2

### Patch Changes

- **No API changes.** Peer dependencies are unchanged (`react` / `react-dom` 18 or 19), and the
  published files keep the same names (`dist/index.js`, `dist/index.cjs`, `dist/voxsheet.css`).
- Internal: the build and test toolchain was updated to the latest majors — Vite 8 (Rolldown),
  `@vitejs/plugin-react` 6, Vitest 5, jsdom 31, TypeScript 6.0 and `eslint-plugin-react-hooks` 7.
  Developing the library now needs Node.js `^22.22.2 || ^24.15.0 || >=26` (`.nvmrc` is 26); this
  does not affect apps that use the package.
- The live demo now runs on React 19.
- Documentation (README and the docs site) was corrected to match actual behavior. Among other things:
  `--vox-row-height` / `--vox-font-size` cannot be overridden from a stylesheet (use `rowHeight` / `density` /
  `style`); dark-mode color overrides need the dark selectors too; `validate` runs only when the cell editor commits;
  renaming or reordering columns discards uncommitted edits; `onError` never reports `"commit"`; a custom
  `platform.notify` must honor `opts.id` so the grid can close its loading toast.

## 1.3.1

### Minor Changes

- **Typing into a cell no longer loses the first character.** Opening the editor by typing (or by
  committing an IME composition) used to select the inserted text, so the next keystroke replaced
  it. The caret is now placed at the end; `F2` and double-click still select the whole value.
- **Cut only clears cells once the clipboard write succeeded.** A denied or failed clipboard write
  used to clear the selection anyway, losing the data with nothing on the clipboard.
- **Copy writes inside the user gesture when it can.** Selections that are already cached are
  serialised and written synchronously (browsers that require a user gesture, such as Safari, no
  longer reject the write); larger selections keep the existing bulk-fetch path.
- **Undo/redo keep the original value.** Redoing an edit used to forget the cell's original value,
  so the dirty mark never cleared when the value was typed back and `getLocalEdits()` reported
  `oldValue: null`.
- **Edits on rows that were never fetched can be undone.** Pasting or filling into rows outside the
  cache recorded `null` as the original value, so undo emptied those cells. Their original value is
  now treated as unknown and undo simply drops the edit, revealing the underlying data.
- **Sorting and filtering stay available in `readOnly`.** The header buttons were hidden entirely;
  they are read-only operations and are now shown (only editing affordances are suppressed).
- **Validation keeps the editor open.** A value rejected by `Column.validate` used to close the
  editor and discard what was typed; the editor now stays open with the text so it can be fixed,
  and Enter / Tab / clicking away do not leave the cell.
- **Frozen-column selection outlines stay pinned.** The outline of a selection covering frozen
  columns scrolled away from its cells; it is now drawn in a layer that follows the frozen columns.
- **Wheel scrolling over the header and frozen band respects `deltaMode`.** Browsers that report
  line-based deltas (Firefox) scrolled a few pixels per notch.
- **IME composition works on frozen rows**, and stray keystrokes no longer leak into it. The
  composition overlay is rendered in the frozen band as well, and characters typed with no active
  cell (or in `readOnly`) are no longer collected by the hidden focus holder.
- **Partial fetch failures are visible and retryable.** A chunk that failed while other rows were
  displayed left blank rows with no feedback, and the error state stuck around after later
  successes. Failed chunks are now tracked, a small retry bar (`.vox-error-bar`) appears, and the
  status clears once nothing is failing.
- **Paste can grow the sheet.** A paste that runs past the last row now asks the host for the
  missing rows through `onAppendRow(atRow, count)` and waits (up to 5 s) for the row count to grow
  before pasting the rest — pasting 20 rows into a 10-row sheet no longer stops at row 10.
  `onAppendRow` may return a Promise; hosts should grow the row count without changing
  `queryKey`. Anything that still does not fit is skipped and reported instead of being dropped
  silently (new label `pasteClipped`).
- **Autofill is size-guarded** like paste and delete (100 000 cells) and never fills past the last
  row, so dragging with edge auto-scroll cannot generate a huge edit in one go.
- **Rows still loading show a placeholder** (`.vox-cell--pending`) instead of looking like empty
  data.
- **Menus return focus to the grid** when they close, so keyboard navigation continues; the
  context-menu Paste item is disabled where the clipboard cannot be read (Ctrl+V still works).
- **`select` editors open their dropdown** on supported browsers, and `date` editors show the
  current value even when the cell holds epoch milliseconds.
- **Accessibility.** The row-number gutter is a `rowheader` and counts as column 1 (`aria-colindex`
  shifted, `aria-colcount` includes it), layout wrappers between the grid and its rows are marked
  `presentation`, and `aria-activedescendant` is carried by the element that actually has focus.
- **Open editors close when the query changes**, alongside the local edits that were already
  discarded (an editor left over a re-sorted result would commit to the wrong record).
- **Overlays are anchored to the grid.** `.vox-sheet` is now positioned, so the loading / empty /
  error overlays (and the new retry bar) are placed against the grid instead of whichever ancestor
  happened to be positioned.
- Internal: in-flight fetches are aborted on unmount, and the cache / edit invalidation key is
  computed in one place.

## 1.3.0

### Minor Changes

- **Select (dropdown) columns.** A column can declare `type: "select"` with
  `options: { value, label? }[]`. Cells display the matching option's label, the editor becomes a dropdown (choosing an
  option commits immediately), and paste / autofill resolve raw strings back to option values. Fully additive — existing
  column types are unchanged.
- **Bootstraps from `totalRows={0}`.** The grid now fetches the first chunk even when the total is unknown (or `0`) so
  `FetchResult.total` can establish the real count. The README quick-start pattern (`useState(0)` synced from responses)
  now works without workarounds.
- **Local edits are discarded when the query changes.** Edits are positional (display-row indexed); when `sort` /
  `filters` / `search` / `columns` /
  `queryKey` change, the same index points at a different record, so keeping the buffer risked committing edits to the
  wrong rows. The grid now clears edits and undo history on invalidation (`onDirtyChange(false)` fires); hosts that want
  to protect unsaved edits should confirm before applying query changes (see demo).
- **Copy / export cover unfetched rows.** Copying a selection that spans rows not in the cache now bulk-fetches the
  missing ranges first (2 000-row chunks)
  instead of silently emitting empty cells. Copies above 100 000 cells ask for confirmation via `platform.confirm`; a
  hard cap (1 000 000 cells) still applies. A new context-menu item exports the selection as CSV via
  `platform.saveFile`.
- **Copy writes raw values.** Clipboard output now serialises raw cell values instead of formatted text, so copying a
  currency-formatted number and pasting it back no longer turns it into a string.
- **Autofill in all four directions + fill-to-end.** The fill handle now fills up / left / right as well as down
  (pattern repeats), and double-clicking the handle emits `onAutoFill({ ..., toEnd: true })` for host-driven
  fill-to-end.
- **Excel-style paste.** Paste anchors at the top-left of the active selection, tiles the clipboard data when the
  selection is an exact multiple of it (paste-expand), selects the pasted range, and is size-guarded. Pasting uses the
  native `paste` event, which also fixes paste on Firefox (no `readText`).
- **Sort: click replaces, Shift+click appends.** A plain header-sort click now sorts by that column alone (asc → desc →
  none); Shift+click builds multi-column sorts. Previously every click appended, silently creating multi-sorts.
- **Delete clears the selection.** The Delete key clears every editable cell in the selection (string → `""`, others →
  `null`) without opening an editor; Backspace still opens an empty editor on the active cell. Cut uses the same
  per-type empty values.
- **Type-specific editors.** `boolean` columns edit via a true/false dropdown and toggle with the Space key; `date`
  columns use a native date input; `number`
  columns get a decimal input mode.
- **IME direct input.** Starting Japanese (or any IME) composition directly on a cell now opens the editor with the
  composed text, via an internal focus-holder textarea that shows the composition over the active cell.
- **Error overlay with retry.** A failed initial load now shows a built-in error overlay with a Retry button (labels
  `error` / `retry`) instead of a blank grid;
  `onError` still fires.
- **Selection stats honour unfetched rows.** Stats are computed over loaded cells only and `SelectionStats.partial` is
  set when the selection includes rows not in the cache (previously unfetched cells silently skewed sums/averages).
- **Robustness / correctness fixes.** Stale responses from `fetchRows`
  implementations that ignore `AbortSignal` can no longer poison the cache after an invalidation; `queryKey` is compared
  by serialised content (an inline object literal no longer causes infinite refetching); the chunk cache is LRU-bounded
  (64 chunks) so scrolling through millions of rows no longer grows memory unboundedly; keyboard navigation follows
  horizontally (and respects frozen columns); Home/End/PageUp/PageDown/Enter now work in `readOnly`; drag-selection and
  fill auto-scroll at viewport edges; right-click selects the cell under the cursor before opening the context menu
  (which is now keyboard-navigable, closes on Escape, clamps to the viewport, and offers Copy/CSV-export in `readOnly`);
  the wheel works over the header and frozen band; frozen-column selection / search backgrounds are opaque again;
  selection outlines clamp correctly across the frozen band; the built-in confirm modal and toasts follow dark mode;
  `Intl` formatters are cached; scrolling re-renders only when the visible row range changes; ARIA row indices include
  the header row, `role="row"` is set on body rows, and `aria-activedescendant` tracks the active cell.

## 1.2.0

### Minor Changes

- **Auto-fitting row-number gutter.** The left row-number column width now auto-fits to the largest displayable row
  number (derived from `totalRows`) instead of a fixed 52px, so large counts such as `"1,000,000"` or `"100,000,000"`
  are no longer clipped. The computed width is the single source used everywhere it matters — the top-left corner, each
  row-number cell, the column X-offset origin, the horizontal scroll width, the `frozenColumns` sticky offset, and the
  `--vox-row-header-width` CSS variable — so widening it never misaligns headers and body cells. Two new props:
  `rowHeaderWidth` (explicit width, wins over auto) and `autoRowHeaderWidth` (default
  `true`; set `false` for the legacy fixed 52px). The width is clamped to 52–120px and recomputed when `totalRows`
  changes.
- **Blank gutter for chosen rows.** `FetchResult.ordinals[i]` now accepts `null` to render a **blank** row-number gutter
  for that row (the cell, borders, and height are kept — only the text is emptied). This lets a host blank the gutter of
  a frozen header row while numbering the data rows from 1. `undefined` keeps the previous
  `offset + i + 1` fallback, so the two are distinguished and existing callers are unaffected.
- **Edited-cell highlight off by default.** Editing or pasting no longer tints cells yellow: the dirty (uncommitted
  edit) background now defaults to `transparent`, so the cell keeps its normal color. The highlight stays fully
  configurable — override
  `--vox-color-dirty-bg` (per theme) to re-enable it (recommended light
  `rgba(212, 167, 44, 0.18)`, dark `rgba(187, 128, 9, 0.25)`). The dirty layer now sits beneath the selection /
  frozen-column / search backgrounds, so the transparent default never breaks them and an enabled highlight only tints
  plain cells. Dirty tracking itself (the `--dirty` class, `onDirtyChange`, `getLocalEdits`) is unchanged.

## 1.1.0

### Minor Changes

- **Row & column freezing.** `frozenRows` renders the first N rows in a fixed band above the scrolling body (only
  horizontal scroll syncs); the body covers rows
  `[frozenRows, total)` so frozen rows are never duplicated, and the leading chunk (s) covering them are always fetched.
  `frozenColumns` freezes the first N columns to the left with sticky positioning during horizontal scroll. The two
  compose (the top-left intersection stays pinned in both directions).
- **Per-column sort modes.** A `Column` can declare `sortModes` (`{ id, label }[]`)
  and an optional `defaultSortMode`; the header shows a `▾` picker so the user can choose _how_ a column is ordered
  (e.g. text vs numeric). The chosen id rides on
  `SortSpec.mode`, which the host translates on the backend — the grid carries the id and holds no comparison rules.
  Columns without `sortModes` are unchanged (no
  `mode` sent), so this is fully backward compatible.
- **Column drag-and-drop reordering** via a new `onColumnReorder(from, to)`
  callback. Dragging a column header shows an insertion indicator and emits the move; the column order stays
  host-controlled (reflect it by reordering
  `columns`). Omitting the callback disables header dragging.
- **Filter-count badge.** The header filter button shows a count badge when a column has more than one active
  `FilterSpec`, so multi-condition filters are visible at a glance.
- **Loading & empty-state fixes.** The loading overlay now appears during any refetch that cleared the rows (e.g.
  sort/filter), not only on first load; and a query that returns `total: 0` now shows the empty state instead of blank
  rows.

## 1.0.0

- Initial public release: DOM-based virtual scrolling for millions of rows, Excel-like range selection / editing /
  autofill / clipboard / column resize, host-controlled (server-driven) sort / filter / search, imperative handle,
  `platform` adapter, icons, themes, and i18n.
