import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { PointerEvent as ReactPointerEvent } from "react"
import { useEdgeScroll } from "./useEdgeScroll"
import { useLatest } from "./useLatest"

/** 「クリック」ではなく「ドラッグ」とみなす移動量(px)。 */
const DRAG_THRESHOLD = 5

type Axis = "x" | "y" | "both"
type Press = { x: number; y: number; id: number; axis: Axis }

type Handlers = {
    /**
     * ドラッグとみなす距離を超えてから、動くたびに呼ばれる。scroll と戻り値は EdgeStep と同じで、
     * true を返している間は、ポインタが止まっていてもくり返し呼ばれる。
     */
    onMove: (e: PointerEvent, scroll: boolean) => boolean
    /** ドラッグして離したとき。 */
    onDrop: (e: PointerEvent) => void
    /** 動かさずに離したとき。 */
    onClick?: () => void
    /** 終わったとき（離した・Esc・中断）。onDrop / onClick より先に呼ばれる。 */
    onEnd: () => void
}

/**
 * 押して動かして離す操作。Esc と pointercancel で取り消す。
 * HTML5 のドラッグ＆ドロップは使わない。ファイルのドロップを受け取るデスクトップアプリ
 *（Windows の Tauri の既定設定）では、画面内の HTML5 ドラッグが届かないため。
 */
export const usePointerDrag = (handlers: Handlers) => {
    const [press, setPress] = useState<Press | null>(null)
    const movedRef = useRef(false)
    // 押した直後の mousedown から見るため、state とは別に持つ。
    const activeRef = useRef(false)
    const latest = useLatest(handlers)
    const edgeScroll = useEdgeScroll()

    const start = useCallback((e: ReactPointerEvent, axis: Axis) => {
        movedRef.current = false
        activeRef.current = true
        setPress({ x: e.clientX, y: e.clientY, id: e.pointerId, axis })
    }, [])
    const cancel = useCallback(() => {
        if (!activeRef.current) return
        movedRef.current = false
        activeRef.current = false
        edgeScroll.stop()
        setPress(null)
        latest.current.onEnd()
    }, [latest, edgeScroll])
    const isActive = useCallback(() => activeRef.current, [])

    useEffect(() => {
        if (!press) return
        const onMove = (e: PointerEvent) => {
            if (e.pointerId !== press.id) return
            if (!movedRef.current) {
                const dx = press.axis === "y" ? 0 : Math.abs(e.clientX - press.x)
                const dy = press.axis === "x" ? 0 : Math.abs(e.clientY - press.y)
                if (Math.max(dx, dy) < DRAG_THRESHOLD) return
                movedRef.current = true
            }
            edgeScroll.move((scroll) => latest.current.onMove(e, scroll))
        }
        const onUp = (e: PointerEvent) => {
            if (e.pointerId !== press.id) return
            const { onDrop, onClick } = latest.current
            const moved = movedRef.current
            cancel()
            if (moved) onDrop(e)
            else onClick?.()
        }
        const onCancel = (e: PointerEvent) => {
            if (e.pointerId === press.id) cancel()
        }
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") cancel()
        }
        window.addEventListener("pointermove", onMove)
        window.addEventListener("pointerup", onUp)
        window.addEventListener("pointercancel", onCancel)
        window.addEventListener("keydown", onKey)
        return () => {
            window.removeEventListener("pointermove", onMove)
            window.removeEventListener("pointerup", onUp)
            window.removeEventListener("pointercancel", onCancel)
            window.removeEventListener("keydown", onKey)
        }
    }, [press, cancel, latest, edgeScroll])

    return useMemo(() => ({ start, cancel, isActive }), [start, cancel, isActive])
}
