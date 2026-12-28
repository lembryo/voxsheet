import { useEffect, useMemo, useRef } from "react"

/** 端のスクロールをくり返す間隔(ms)。 */
const REPEAT_MS = 30

/**
 * ドラッグの 1 回分の処理。scroll が true なら、端にいるときにスクロールもする。
 * まだその方向へスクロールできる端にいれば true を返す。
 */
export type EdgeStep = (scroll: boolean) => boolean

/**
 * ドラッグ中、ポインタが端で止まっていてもスクロールを続ける。
 * ポインタが動くたびに move を呼び、ドラッグが終わったら stop を呼ぶ。
 */
export const useEdgeScroll = () => {
    const timerRef = useRef<number | undefined>(undefined)
    const stepRef = useRef<EdgeStep | null>(null)
    const edgeScroll = useMemo(() => {
        const stop = () => {
            window.clearInterval(timerRef.current)
            timerRef.current = undefined
        }
        const move = (step: EdgeStep) => {
            stepRef.current = step
            // スクロール中は、速さがポインタの動きに左右されないようにタイマーに任せる。
            const running = timerRef.current !== undefined
            const atEdge = step(!running)
            if (!atEdge) stop()
            else if (!running) {
                timerRef.current = window.setInterval(() => {
                    if (!stepRef.current?.(true)) stop()
                }, REPEAT_MS)
            }
        }
        return { move, stop }
    }, [])
    useEffect(() => edgeScroll.stop, [edgeScroll])
    return edgeScroll
}
