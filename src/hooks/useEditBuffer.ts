import { useCallback, useMemo, useRef, useState } from "react"
import type { CellEdit, CellValue } from "../types"

const MAX_UNDO = 200

const keyOf = (row: number, col: number): string => `${row}:${col}`

type Params = {
    onCellChange?: (edit: CellEdit) => void
    onDirtyChange?: (hasChanges: boolean) => void
}

/**
 * ローカル編集レイヤー。未コミットの編集を保持し、Undo/Redo と dirty 追跡を行う。
 * 永続化はしない（ホストが getLocalEdits を取り出してコミットする）。
 *
 * 元の値（original）はセルを初めて編集したときに記録し、そこへ戻ったら dirty を解除する。
 * 未取得（キャッシュ外）の行を貼り付け等で編集した場合は元の値が分からないため、その
 * セルは「元値不明」として扱い、Undo では null で塗り潰さずに編集自体を取り消す。
 */
export const useEditBuffer = ({ onCellChange, onDirtyChange }: Params) => {
    const editsRef = useRef<Map<string, CellValue>>(new Map())
    const originalRef = useRef<Map<string, CellValue>>(new Map())
    /** 元の値が分からないまま編集したセル（未取得行への貼り付け等）。 */
    const unknownBaseRef = useRef<Set<string>>(new Set())
    const undoRef = useRef<CellEdit[][]>([])
    const redoRef = useRef<CellEdit[][]>([])
    // 編集の変化で再描画させるためのバージョン
    const [version, setVersion] = useState(0)

    const notifyDirty = useCallback(() => {
        onDirtyChange?.(editsRef.current.size > 0)
    }, [onDirtyChange])

    /**
     * 1 セルへ値を適用する。base が undefined のときは「元値不明」として扱う
     * （元値が分かっているセルは、その値に戻った時点で dirty を解除する）。
     */
    const applyValue = useCallback(
        (row: number, col: number, value: CellValue, base: CellValue | undefined) => {
            const key = keyOf(row, col)
            if (base === undefined) {
                unknownBaseRef.current.add(key)
                originalRef.current.delete(key)
                editsRef.current.set(key, value)
                onCellChange?.({ row, col, oldValue: null, newValue: value })
                return
            }
            // 元値が判明したら「不明」から昇格させる（後から行が読み込まれた場合など）。
            if (!originalRef.current.has(key)) originalRef.current.set(key, base)
            unknownBaseRef.current.delete(key)
            const original = originalRef.current.get(key) ?? null
            if (value === original) {
                editsRef.current.delete(key)
                originalRef.current.delete(key)
            } else {
                editsRef.current.set(key, value)
            }
            onCellChange?.({ row, col, oldValue: original, newValue: value })
        },
        [onCellChange],
    )

    /**
     * 1 操作（複数セル）を適用し、Undo スタックに 1 アクションとして積む。
     * isBaseKnown が false を返すセルは「元値不明」として記録する（未取得行など）。
     */
    const applyEdits = useCallback(
        (
            edits: CellEdit[],
            getBase: (r: number, c: number) => CellValue,
            isBaseKnown?: (r: number, c: number) => boolean,
        ) => {
            if (edits.length === 0) return
            for (const edit of edits) {
                const known = isBaseKnown ? isBaseKnown(edit.row, edit.col) : true
                applyValue(
                    edit.row,
                    edit.col,
                    edit.newValue,
                    known ? getBase(edit.row, edit.col) : undefined,
                )
            }
            undoRef.current.push(edits)
            if (undoRef.current.length > MAX_UNDO) undoRef.current.shift()
            redoRef.current = []
            setVersion((v) => v + 1)
            notifyDirty()
        },
        [applyValue, notifyDirty],
    )

    /**
     * Undo/Redo で 1 セルを復元する。
     * - 元値不明のセルは、Undo では編集自体を取り消して下位のデータを再表示させ、
     *   Redo では編集を積み直す（null で塗り潰さない）。
     * - original の記録が無い＝そのセルは現在クリーンなので、いま表示している値
     *   （＝復元先と逆側の値）が元の値である。それを base として復元する。
     */
    const restoreValue = useCallback(
        (
            row: number,
            col: number,
            value: CellValue,
            currentValue: CellValue,
            dropIfUnknown: boolean,
        ) => {
            const key = keyOf(row, col)
            if (unknownBaseRef.current.has(key)) {
                if (dropIfUnknown) editsRef.current.delete(key)
                else editsRef.current.set(key, value)
                onCellChange?.({ row, col, oldValue: currentValue, newValue: value })
                return
            }
            const base = originalRef.current.has(key)
                ? (originalRef.current.get(key) as CellValue)
                : currentValue
            applyValue(row, col, value, base)
        },
        [applyValue, onCellChange],
    )

    const undo = useCallback(() => {
        const action = undoRef.current.pop()
        if (!action) return
        for (let i = action.length - 1; i >= 0; i--) {
            const edit = action[i]!
            restoreValue(edit.row, edit.col, edit.oldValue, edit.newValue, true)
        }
        redoRef.current.push(action)
        setVersion((v) => v + 1)
        notifyDirty()
    }, [restoreValue, notifyDirty])

    const redo = useCallback(() => {
        const action = redoRef.current.pop()
        if (!action) return
        for (const edit of action) {
            restoreValue(edit.row, edit.col, edit.newValue, edit.oldValue, false)
        }
        undoRef.current.push(action)
        setVersion((v) => v + 1)
        notifyDirty()
    }, [restoreValue, notifyDirty])

    const getEditedValue = useCallback((row: number, col: number): CellValue | undefined => {
        const key = keyOf(row, col)
        return editsRef.current.has(key) ? editsRef.current.get(key) : undefined
    }, [])

    const isDirty = useCallback(
        (row: number, col: number): boolean => editsRef.current.has(keyOf(row, col)),
        [],
    )

    const getLocalEdits = useCallback((): CellEdit[] => {
        const result: CellEdit[] = []
        for (const [key, newValue] of editsRef.current) {
            const [rs, cs] = key.split(":")
            result.push({
                row: Number(rs),
                col: Number(cs),
                // 元値不明のセル（未取得行への貼り付け等）は null を返す。
                oldValue: originalRef.current.get(key) ?? null,
                newValue,
            })
        }
        return result
    }, [])

    const clear = useCallback(() => {
        editsRef.current.clear()
        originalRef.current.clear()
        unknownBaseRef.current.clear()
        undoRef.current = []
        redoRef.current = []
        setVersion((v) => v + 1)
        onDirtyChange?.(false)
    }, [onDirtyChange])

    const canUndo = useCallback(() => undoRef.current.length > 0, [])
    const canRedo = useCallback(() => redoRef.current.length > 0, [])

    // 返り値の identity を安定させる。毎レンダーで新オブジェクトを返すと、これに依存する
    // getRawValue や選択統計の effect が毎レンダー再実行され、無限ループ
    //（Maximum update depth exceeded）の原因になる。
    return useMemo(
        () => ({
            version,
            applyEdits,
            undo,
            redo,
            getEditedValue,
            isDirty,
            getLocalEdits,
            clear,
            canUndo,
            canRedo,
        }),
        [
            version,
            applyEdits,
            undo,
            redo,
            getEditedValue,
            isDirty,
            getLocalEdits,
            clear,
            canUndo,
            canRedo,
        ],
    )
}
