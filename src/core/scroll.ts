/**
 * ブラウザには要素の高さの上限がある（Chrome は約 3,355 万 px を画面の倍率で割った値）。
 * 行数が多くて上限を超える表では、スクロール用の要素を上限で止め、スクロール量を
 * 引き伸ばして全行に対応させる。
 */

/** 測れなかった環境で使う高さ(px)。主要なブラウザの上限より十分小さい。 */
const FALLBACK_HEIGHT = 10_000_000
const PROBE_HEIGHT = 1_000_000_000

// 上限は画面の倍率が同じなら変わらない。リサイズのたびに測らないよう覚えておく。
let measured: { ratio: number; height: number } | null = null

/** いまの画面で使える要素の高さ(px)。上限ちょうどを避けて少し小さく返す。 */
export const measureMaxElementHeight = (): number => {
    const ratio = window.devicePixelRatio
    if (measured?.ratio === ratio) return measured.height
    const probe = document.createElement("div")
    probe.style.cssText = `position:absolute;visibility:hidden;width:1px;height:${PROBE_HEIGHT}px`
    // 高さ 0 の入れ物に入れて、ページのスクロール範囲を広げないようにする。
    const box = document.createElement("div")
    box.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;overflow:hidden"
    box.appendChild(probe)
    document.body.appendChild(box)
    const limit = probe.getBoundingClientRect().height
    box.remove()
    const height = limit >= FALLBACK_HEIGHT ? Math.floor(limit * 0.95) : FALLBACK_HEIGHT
    measured = { ratio, height }
    return height
}

/** 実際のスクロール量に掛けると「全行を並べたときの位置」になる倍率。収まっていれば 1。 */
export const scrollScaleOf = (total: number, spacer: number, viewport: number): number =>
    total <= spacer || spacer <= viewport ? 1 : (total - viewport) / (spacer - viewport)
