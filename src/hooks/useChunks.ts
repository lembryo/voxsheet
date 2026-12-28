import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { CellValue, Column, FetchRowsFn, FilterSpec, RowId, SortSpec } from "../types"
import { useLatest } from "./useLatest"

const CHUNK = 200
const BULK_CHUNK = 2000
const FETCH_DEBOUNCE_MS = 80
/**
 * キャッシュに保持するチャンク数の上限（LRU）。無制限だと全域スクロールで
 * 100 万行分がメモリに残り続けるため、直近アクセス分だけを保持する。
 * 現在のビューポート・固定行が必要とするチャンクは追い出さない。
 */
const MAX_CACHED_CHUNKS = 64

// ordinal が null の行は行番号（gutter）を空欄で描画する（host が明示的に null を渡した場合）。
// id はホストが ids で返したときだけ入る。
export type VisibleRow = { values: CellValue[]; id: RowId | undefined; ordinal: number | null }

export type ChunkStatus = "idle" | "loading" | "error"

type Params = {
    fetchRows: FetchRowsFn
    totalRows: number
    columns: Column[]
    sort: SortSpec[]
    filters: FilterSpec[]
    search: string | undefined
    queryKey: unknown
    frozenRows: number
    startRow: number
    endRow: number
    onError?: (error: unknown, ctx: { phase: "fetch" | "commit" | "clipboard" }) => void
}

/** queryKey は「シリアライズ可能」契約（docs）。参照同一性ではなく内容で比較する。 */
const stringifyQueryKey = (key: unknown): string => {
    if (key === undefined) return ""
    try {
        return JSON.stringify(key) ?? ""
    } catch {
        return String(key)
    }
}

/**
 * キャッシュとローカル編集の無効化キー。controlled なドメイン状態と queryKey の
 * 「内容」から作る（参照同一性で比較すると、インラインのオブジェクトを渡すホストで
 * 毎レンダー無効化＝無限再取得になる）。VoxSheet 側の編集破棄でも同じ関数を使う。
 */
export const invalidationKeyOf = (
    columns: Column[],
    sort: SortSpec[],
    filters: FilterSpec[],
    search: string | undefined,
    queryKey: unknown,
): string =>
    JSON.stringify({
        columns: columns.map((c) => c.name),
        sort,
        filters,
        search: search ?? null,
    }) + stringifyQueryKey(queryKey)

/**
 * ビューポート範囲をチャンク単位で取得・キャッシュするフック。
 * - sort/filters/search/columns/queryKey の変化でキャッシュを無効化して再取得する。
 * - 取得は debounce し、画面から外れたチャンクの取得は AbortSignal で中断する。
 * - 失敗したチャンクは自動では取り直さない（retryFailed か、画面から一度外れるまで）。
 * - キャッシュは LRU（MAX_CACHED_CHUNKS）で上限管理する。
 * - fetchRange で任意範囲のバルク取得（大量コピー/エクスポート用）を提供する。
 */
export const useChunks = (params: Params) => {
    const {
        fetchRows,
        totalRows,
        columns,
        sort,
        filters,
        search,
        queryKey,
        frozenRows,
        startRow,
        endRow,
        onError,
    } = params

    const cacheRef = useRef<Map<number, VisibleRow[]>>(new Map())
    /** 取得中のチャンク offset と、その中断用コントローラ。 */
    const pendingRef = useRef<Map<number, AbortController>>(new Map())
    const controllersRef = useRef<Set<AbortController>>(new Set())
    /** 取得に失敗したチャンク offset。成功・不要になった時点で外す（error 表示の根拠）。 */
    const failedRef = useRef<Set<number>>(new Set())
    /** チャンクが届いたときの総数。途中までのチャンクを、行が増えたときだけ取り直すために使う。 */
    const chunkTotalRef = useRef<Map<number, number>>(new Map())
    const [rows, setRows] = useState<Map<number, VisibleRow>>(new Map())
    // レスポンス（FetchResult.total）由来の総数。null = まだレスポンス無し（この間は totalRows prop を使う）。
    // 「未確定」と「本当に 0 件」を区別するため number|null にする（0 を prop へフォールバックさせない）。
    const [respTotal, setRespTotal] = useState<number | null>(null)
    const respTotalRef = useRef<number | null>(null)
    const [status, setStatus] = useState<ChunkStatus>("idle")
    // いまのクエリで一度でも取得に成功したか（「まだ分からない」と「0 件」を見分ける）。
    const [loaded, setLoaded] = useState(false)
    const onErrorRef = useLatest(onError)
    // 現在の実効総数（レスポンス優先・D26。無ければ prop）。
    const total = respTotal ?? totalRows

    const invalidationKey = useMemo(
        () => invalidationKeyOf(columns, sort, filters, search, queryKey),
        [columns, sort, filters, search, queryKey],
    )

    const setTotalFromResponse = useCallback((t: number) => {
        respTotalRef.current = t
        setRespTotal(t)
    }, [])

    /** 行を捨てる。keepTotal なら、次のレスポンスが届くまで前の総数を使い続ける。 */
    const reset = useCallback((keepTotal: boolean) => {
        for (const controller of controllersRef.current) controller.abort()
        controllersRef.current.clear()
        cacheRef.current.clear()
        pendingRef.current.clear()
        failedRef.current.clear()
        chunkTotalRef.current.clear()
        setRows(new Map())
        // 新しいクエリの総数は次のレスポンスで確定させる（古い件数を引きずらない）。
        if (!keepTotal) {
            respTotalRef.current = null
            setRespTotal(null)
        }
        // 旧クエリのエラー状態も引きずらない。
        setStatus("idle")
        setLoaded(false)
    }, [])

    /** 取得中・失敗の残りから状態を決める。 */
    const updateStatus = useCallback(() => {
        if (pendingRef.current.size > 0) setStatus("loading")
        else setStatus(failedRef.current.size > 0 ? "error" : "idle")
    }, [])

    // 無効化（controlled 状態 / queryKey の変化）
    // キャッシュ（ref）と表示行（state）をまとめて捨てる必要があり、render 中には行えないため
    // effect で行う。キーが変わったときだけ走るので連鎖的な再レンダーにはならない。
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        reset(false)
    }, [invalidationKey, reset])

    const rebuildVisible = useCallback(() => {
        const next = new Map<number, VisibleRow>()
        for (const [offset, chunk] of cacheRef.current) {
            chunk.forEach((row, i) => next.set(offset + i, row))
        }
        setRows(next)
    }, [])

    /** FetchResult の行を VisibleRow に変換する。 */
    const toVisibleRows = useCallback(
        (
            data: CellValue[][],
            ids: RowId[],
            ordinals: (number | null)[],
            offset: number,
        ): VisibleRow[] =>
            data.map((values, i) => {
                // ordinals[i] が明示的に null の行は行番号を空欄にする（例: 固定ヘッダ行）。
                // undefined（範囲外/未指定）は従来どおり offset+i+1 にフォールバックする。
                const ord = ordinals[i]
                return {
                    values,
                    id: ids[i],
                    ordinal: ord === undefined ? offset + i + 1 : ord,
                }
            }),
        [],
    )

    const loadChunks = useCallback(async () => {
        // respTotal は state を参照する（deps に含める）。総数確定で loadChunks の identity が
        // 変わり debounce effect が再実行されるため、確定後に必要になった残りのチャンク
        //（初回に effectiveTotal で弾かれた分）が自動で取得される。
        const effectiveTotal = respTotal ?? totalRows
        const offsets: number[] = []
        // 固定行（先頭 frozenRows 行）は常にビューポート外へ描画するため、スクロール位置に
        // 依らず先頭側のチャンクを取得しておく。frozenRows が 1 チャンクを跨ぐ場合も網羅する。
        if (frozenRows > 0) {
            const frozenTo =
                Math.ceil(Math.min(frozenRows, Math.max(effectiveTotal, 1)) / CHUNK) * CHUNK
            for (let o = 0; o < frozenTo; o += CHUNK) offsets.push(o)
        }
        const from = Math.floor(startRow / CHUNK) * CHUNK
        const to = Math.ceil(endRow / CHUNK) * CHUNK
        for (let o = from; o < to; o += CHUNK) {
            if (o >= 0) offsets.push(o)
        }

        // 固定行側とビューポート側でチャンクが重なりうる（例: 先頭付近）。重複取得を避けるため
        // 一意化してからフィルタする。
        const needed = [...new Set(offsets)]
        const targets = needed.filter((o) => {
            if (pendingRef.current.has(o)) return false
            // 失敗したチャンクを再描画のたびに取り直すと、失敗し続ける限り要求が止まらない。
            if (failedRef.current.has(o)) return false
            const cached = cacheRef.current.get(o)
            if (cached) {
                // 届いたあとに行が増えて、途中までしか無いチャンクだけを取り直す。
                const grown = effectiveTotal > (chunkTotalRef.current.get(o) ?? effectiveTotal)
                return grown && cached.length < Math.min(CHUNK, effectiveTotal - o)
            }
            if (o < effectiveTotal) return true
            // レスポンスがまだ無い間（取り直しも含む）は、総数が 0 でも先頭チャンクを取得して
            // 総数を確定させる。これが無いと totalRows=0 で始めたホスト（README の
            // クイックスタート形）は一度も fetch されずデッドロックする。
            return !loaded && o === 0
        })

        const neededSet = new Set(needed)
        // 画面から外れたチャンクの取得は止める。
        for (const [offset, controller] of pendingRef.current) {
            if (neededSet.has(offset)) continue
            controller.abort()
            pendingRef.current.delete(offset)
            controllersRef.current.delete(controller)
        }
        // 画面から外れた（もう必要ない）チャンクの失敗は引きずらない。
        for (const offset of failedRef.current) {
            if (!neededSet.has(offset)) failedRef.current.delete(offset)
        }

        // 今必要なチャンクを LRU の最新側へ移動する（Map の挿入順 = 古い順）。
        for (const o of needed) {
            const cached = cacheRef.current.get(o)
            if (cached) {
                cacheRef.current.delete(o)
                cacheRef.current.set(o, cached)
            }
        }

        // LRU 追い出し: 今必要なチャンクは残し、古いものから上限まで削る。
        const evict = () => {
            for (const key of cacheRef.current.keys()) {
                if (cacheRef.current.size <= MAX_CACHED_CHUNKS) break
                if (!neededSet.has(key)) cacheRef.current.delete(key)
            }
        }

        const jobs = targets.map(async (offset) => {
            const controller = new AbortController()
            pendingRef.current.set(offset, controller)
            controllersRef.current.add(controller)
            // 常に 1 チャンク分を要求する。総数が未確定（初回や stale）でも
            // チャンク満杯を取りに行き、サーバ側が末尾でクランプして返す。
            // ここで effectiveTotal でクランプすると、総数が小さく見える初回に
            // limit が極端に小さくなり（例: 1）、そのチャンクが過小取得のまま
            // キャッシュされて二度と取り直されない不具合になる。
            const limit = CHUNK
            try {
                const result = await fetchRows(
                    { offset, limit, sort, filters, search },
                    controller.signal,
                )
                // reset 済み（abort 済み）の取得が resolve しても書き込まない。
                // signal を無視する fetchRows（in-memory 実装等）でも、旧クエリの
                // stale データが新しいキャッシュを汚染しないようにする。
                if (controller.signal.aborted) return
                cacheRef.current.set(
                    offset,
                    toVisibleRows(result.data, result.ids, result.ordinals, offset),
                )
                failedRef.current.delete(offset)
                chunkTotalRef.current.set(offset, result.total ?? effectiveTotal)
                if (typeof result.total === "number") setTotalFromResponse(result.total)
                setLoaded(true)
                // 届いたチャンクから順に表示する（遅いチャンクを待たない）。
                evict()
                rebuildVisible()
            } catch (error) {
                if (controller.signal.aborted) return
                failedRef.current.add(offset)
                onErrorRef.current?.(error, { phase: "fetch" })
            } finally {
                // 中断済みの取得は、その時点で取得中の一覧から外してある。同じ offset で
                // 始まった新しい取得を消さないよう、自分のものだけを外す。
                if (pendingRef.current.get(offset) === controller) {
                    pendingRef.current.delete(offset)
                    controllersRef.current.delete(controller)
                    updateStatus()
                }
            }
        })
        updateStatus()
        await Promise.all(jobs)
    }, [
        fetchRows,
        sort,
        filters,
        search,
        startRow,
        endRow,
        frozenRows,
        respTotal,
        loaded,
        totalRows,
        onErrorRef,
        updateStatus,
        rebuildVisible,
        toVisibleRows,
        setTotalFromResponse,
    ])

    // 範囲変化に対する debounce 付きフェッチ
    useEffect(() => {
        const timer = setTimeout(() => {
            void loadChunks()
        }, FETCH_DEBOUNCE_MS)
        return () => clearTimeout(timer)
    }, [loadChunks])

    // total は respTotal ?? totalRows の派生値なので、totalRows prop の変化（フィルタ解除等）は
    // 自動で反映される（専用の同期 effect は不要）。

    // 取り直しは次の描画のあとで行う。データの更新と同時に呼ばれたとき、その場で取りに行くと
    // 更新前の fetchRows を使ってしまう。
    const [refreshCount, setRefreshCount] = useState(0)
    const loadChunksRef = useLatest(loadChunks)
    const invalidate = useCallback(() => {
        reset(true)
        setRefreshCount((n) => n + 1)
    }, [reset])
    useEffect(() => {
        if (refreshCount > 0) void loadChunksRef.current()
    }, [refreshCount, loadChunksRef])

    /** 失敗したチャンクだけを取り直す（キャッシュ済みの行は保持する）。 */
    const retryFailed = useCallback(() => {
        failedRef.current.clear()
        void loadChunks()
    }, [loadChunks])

    /**
     * [start, end) の行をバルク取得して返す（大量コピー/エクスポート用）。
     * キャッシュ済みの行はそのまま使い、欠けている範囲だけを BULK_CHUNK 単位で取得する。
     * 取得結果はビューポートキャッシュには入れない（LRU を汚さない）。
     * 失敗時は例外を投げる（呼び出し側でハンドリング）。待つ間に条件が変わって中断されたら
     * null を返す（足りない行を「空」と取り違えないため）。
     */
    const fetchRange = useCallback(
        async (start: number, end: number): Promise<Map<number, VisibleRow> | null> => {
            const out = new Map<number, VisibleRow>()
            const effectiveTotal = respTotalRef.current ?? totalRows
            let r = Math.max(0, start)
            const e = Math.min(end, effectiveTotal)
            while (r < e) {
                const chunkOffset = Math.floor(r / CHUNK) * CHUNK
                const cached = cacheRef.current.get(chunkOffset)
                if (cached && cached.length > r - chunkOffset) {
                    const from = r - chunkOffset
                    const until = Math.min(cached.length, e - chunkOffset)
                    for (let i = from; i < until; i++) out.set(chunkOffset + i, cached[i]!)
                    r = chunkOffset + until
                    continue
                }
                const limit = Math.min(BULK_CHUNK, e - r)
                const controller = new AbortController()
                controllersRef.current.add(controller)
                try {
                    const result = await fetchRows(
                        { offset: r, limit, sort, filters, search },
                        controller.signal,
                    )
                    if (controller.signal.aborted) return null
                    const chunk = toVisibleRows(result.data, result.ids, result.ordinals, r)
                    chunk.forEach((row, i) => out.set(r + i, row))
                    // 空レスポンス（末尾到達など）で無限ループしない。
                    r += Math.max(1, chunk.length)
                    if (chunk.length === 0) break
                } catch (error) {
                    if (controller.signal.aborted) return null
                    throw error
                } finally {
                    controllersRef.current.delete(controller)
                }
            }
            return out
        },
        [fetchRows, sort, filters, search, totalRows, toVisibleRows],
    )

    // アンマウント時に進行中の取得を中断する（不要なレスポンス待ちを残さない）。
    useEffect(() => {
        const controllers = controllersRef.current
        return () => {
            for (const controller of controllers) controller.abort()
            controllers.clear()
        }
    }, [])

    return { rows, total, status, loaded, invalidate, retryFailed, fetchRange }
}
