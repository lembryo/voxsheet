import type { VoxLabels } from "./types"

/** 内蔵 UI の既定文言（英語）。`labels` prop で部分上書きできる。 */
export const DEFAULT_LABELS: VoxLabels = {
    loading: "Loading…",
    empty: "No rows",
    error: "Failed to load rows",
    retry: "Retry",
    contextCut: "Cut",
    contextCopy: "Copy",
    contextPaste: "Paste",
    contextInsertRowAbove: "Insert row above",
    contextInsertRowBelow: "Insert row below",
    contextDeleteRows: "Delete rows",
    contextExportCsv: "Export selection as CSV",
    contextInsertColumnLeft: "Insert column left",
    contextInsertColumnRight: "Insert column right",
    contextDeleteColumns: "Delete columns",
    contextHideColumns: "Hide columns",
    contextSortAscending: "Sort ascending",
    contextSortDescending: "Sort descending",
    contextFilter: "Filter…",
    filterButton: "Filter",
    sortButton: "Sort",
    addColumn: "Add column",
    contextUndo: "Undo",
    contextRedo: "Redo",
    sortOptions: "Sort options",
    sortClear: "Clear sort",
    confirmLargeCopyTitle: "Copy a large selection",
    confirmLargeCopyMessage: "The selection is large and copying may take a while. Continue?",
    confirmOk: "OK",
    confirmCancel: "Cancel",
    preparingCopy: "Preparing data…",
    selectionTooLarge: "The selection is too large for this operation",
    pasteClipped: "Some cells did not fit in the sheet and were not pasted",
    cutMultipleRanges: "Only one range can be cut at a time",
    invalidValue: "Invalid value",
    copyFailed: "Could not copy to the clipboard",
    changedWhileWaiting: "The rows changed while waiting, so nothing was done",
}

export const resolveLabels = (overrides?: Partial<VoxLabels>): VoxLabels =>
    overrides ? { ...DEFAULT_LABELS, ...overrides } : DEFAULT_LABELS
