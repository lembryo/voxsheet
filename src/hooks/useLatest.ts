import type { RefObject } from "react"
import { useEffect, useLayoutEffect, useRef } from "react"

/** サーバ側描画では layout effect が警告になるため、ブラウザでだけ使う。 */
export const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect

/**
 * 最新の値を指す ref。ホストがその場で書いた（毎回新しい）コールバックを渡しても effect を
 * 再実行しないためや、待ち時間のあとで最新の状態を見るために使う。
 */
export const useLatest = <T>(value: T): RefObject<T> => {
    const ref = useRef(value)
    useIsomorphicLayoutEffect(() => {
        ref.current = value
    })
    return ref
}
