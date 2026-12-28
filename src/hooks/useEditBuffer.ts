import { useCallback, useMemo, useRef, useState } from "react"
import type { CellAddress, CellEdit, CellValue } from "../types"
import { useLatest } from "./useLatest"

const MAX_UNDO = 200

const keyOf = (row: number, col: number): string => `${row}:${col}`

type Params = {
    onCellChange?: (edit: CellEdit) => void
    onDirtyChange?: (hasChanges: boolean) => void
}

/** 1 セルの編集状態。edited が false なら未編集（元のデータを表示している）。 */
type CellState = { edited: boolean; value: CellValue }

/** Undo/Redo の 1 セル分。操作の前後の状態をそのまま覚え、戻すときは書き戻すだけにする。 */
type Change = { row: number; col: number; before: CellState; after: CellState; base?: CellValue }

/**
 * ローカル編集レイヤー。未コミットの編集を保持し、Undo/Redo と dirty 追跡を行う。
 * 永続化はしない（ホストが getLocalEdits を取り出してコミットする）。
 *
 * 元の値（original）は、分かった時点で記録し、そこへ戻ったら dirty を解除する。
 * 未取得（キャッシュ外）の行を貼り付け等で編集した場合は元の値が分からないため、記録せずに
 * 編集だけを持つ。未編集の状態へ戻すときは編集を取り除き、null では塗り潰さない。
 */
export const useEditBuffer = ({ onCellChange, onDirtyChange }: Params) => {
    const editsRef = useRef<Map<string, CellValue>>(new Map())
    const originalRef = useRef<Map<string, CellValue>>(new Map())
    /** 編集を元の値に戻したセルと、その値。保存中に戻された分を clear(saved) で見分ける。 */
    const revertedRef = useRef<Map<string, CellValue>>(new Map())
    const undoRef = useRef<Change[][]>([])
    const redoRef = useRef<Change[][]>([])
    const onCellChangeRef = useLatest(onCellChange)
    const onDirtyChangeRef = useLatest(onDirtyChange)
    // 編集の変化で再描画させるためのバージョン
    const [version, setVersion] = useState(0)

    const finishAction = useCallback(() => {
        setVersion((v) => v + 1)
        onDirtyChangeRef.current?.(editsRef.current.size > 0)
    }, [onDirtyChangeRef])

    /**
     * 1 操作（複数セル）を適用し、Undo スタックに 1 アクションとして積む。
     * isBaseKnown が false を返すセルは元の値が分からないものとして扱う（未取得行など）。
     */
    const applyEdits = useCallback(
        (
            edits: CellEdit[],
            getBase: (r: number, c: number) => CellValue,
            isBaseKnown?: (r: number, c: number) => boolean,
        ) => {
            if (edits.length === 0) return
            const changes: Change[] = []
            for (const { row, col, newValue } of edits) {
                const key = keyOf(row, col)
                const before: CellState = editsRef.current.has(key)
                    ? { edited: true, value: editsRef.current.get(key) ?? null }
                    : { edited: false, value: null }
                // 一度分かった元の値は、行がキャッシュから外れても使い続ける。
                if (!originalRef.current.has(key) && (!isBaseKnown || isBaseKnown(row, col))) {
                    originalRef.current.set(key, getBase(row, col))
                }
                const base = originalRef.current.get(key)
                const edited = base === undefined || newValue !== base
                if (edited) {
                    editsRef.current.set(key, newValue)
                } else {
                    editsRef.current.delete(key)
                    originalRef.current.delete(key)
                    revertedRef.current.set(key, newValue)
                }
                changes.push({ row, col, before, after: { edited, value: newValue }, base })
                onCellChangeRef.current?.({ row, col, oldValue: base ?? null, newValue })
            }
            undoRef.current.push(changes)
            if (undoRef.current.length > MAX_UNDO) undoRef.current.shift()
            redoRef.current = []
            finishAction()
        },
        [finishAction, onCellChangeRef],
    )

    /** Undo/Redo で 1 セルを指定の状態へ戻す。 */
    const restore = useCallback(
        ({ row, col, base }: Change, state: CellState) => {
            const key = keyOf(row, col)
            const known = originalRef.current.has(key) ? originalRef.current.get(key) : base
            if (state.edited) {
                editsRef.current.set(key, state.value)
                if (known !== undefined) originalRef.current.set(key, known)
            } else {
                editsRef.current.delete(key)
                originalRef.current.delete(key)
                // 元の値が分からないまま編集を取り消したときは、伝えられる値が無いので通知しない
                //（null を伝えると、都度保存するホストが元の値を消してしまう）。
                if (known === undefined) return
                revertedRef.current.set(key, known)
            }
            onCellChangeRef.current?.({
                row,
                col,
                oldValue: known ?? null,
                newValue: state.edited ? state.value : (known ?? null),
            })
        },
        [onCellChangeRef],
    )

    /** 直前の操作を取り消す。戻したセルの位置を返す（無ければ空）。 */
    const undo = useCallback((): CellAddress[] => {
        const changes = undoRef.current.pop()
        if (!changes) return []
        for (let i = changes.length - 1; i >= 0; i--) restore(changes[i]!, changes[i]!.before)
        redoRef.current.push(changes)
        finishAction()
        return changes.map(({ row, col }) => ({ row, col }))
    }, [restore, finishAction])

    /** 取り消した操作をやり直す。変わったセルの位置を返す（無ければ空）。 */
    const redo = useCallback((): CellAddress[] => {
        const changes = redoRef.current.pop()
        if (!changes) return []
        for (const change of changes) restore(change, change.after)
        undoRef.current.push(changes)
        finishAction()
        return changes.map(({ row, col }) => ({ row, col }))
    }, [restore, finishAction])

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

    /**
     * 編集と履歴を捨てる。saved（保存した編集）を渡すと、保存を待つ間に変わったセルは残し、
     * 元の値を保存した値に置き換える。
     */
    const clear = useCallback(
        (saved?: CellEdit[]) => {
            if (saved) {
                for (const { row, col, newValue } of saved) {
                    const key = keyOf(row, col)
                    const reverted = revertedRef.current.get(key)
                    if (editsRef.current.has(key)) {
                        if (editsRef.current.get(key) === newValue) {
                            editsRef.current.delete(key)
                            originalRef.current.delete(key)
                            continue
                        }
                    } else if (reverted !== undefined) {
                        editsRef.current.set(key, reverted)
                    } else {
                        continue
                    }
                    originalRef.current.set(key, newValue)
                }
            } else {
                editsRef.current.clear()
                originalRef.current.clear()
            }
            revertedRef.current.clear()
            undoRef.current = []
            redoRef.current = []
            finishAction()
        },
        [finishAction],
    )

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
