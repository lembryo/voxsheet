import { describe, expect, it, vi } from "vitest"
import { useState } from "react"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { VoxSheet } from "./VoxSheet"
import type { FetchResult, FetchRowsFn, SortSpec } from "./types"

const emptyResult: FetchResult = { data: [], ids: [], ordinals: [], total: 0 }

/** offset..offset+limit の行を `r{n}` という 1 セル値で返す決定論的な fetchRows。 */
const makeFetchRows =
    (total: number): FetchRowsFn =>
    async ({ offset, limit }) => {
        const count = Math.max(0, Math.min(limit, total - offset))
        const data: string[][] = []
        const ids: number[] = []
        const ordinals: number[] = []
        for (let i = 0; i < count; i++) {
            data.push([`r${offset + i}`])
            ids.push(offset + i + 1)
            ordinals.push(offset + i + 1)
        }
        return { data, ids, ordinals, total }
    }

describe("VoxSheet", () => {
    it("renders column headers", () => {
        const fetchRows = vi.fn().mockResolvedValue(emptyResult)

        render(
            <VoxSheet
                columns={[{ name: "A" }, { name: "B" }, { name: "C" }]}
                totalRows={0}
                fetchRows={fetchRows}
            />,
        )

        expect(screen.getByRole("columnheader", { name: "A" })).toBeInTheDocument()
        expect(screen.getByRole("columnheader", { name: "B" })).toBeInTheDocument()
        expect(screen.getByRole("columnheader", { name: "C" })).toBeInTheDocument()
    })

    it("has correct aria-rowcount", () => {
        const fetchRows = vi
            .fn()
            .mockResolvedValue({ ...emptyResult, total: 1_000_000 } satisfies FetchResult)

        render(<VoxSheet columns={[{ name: "A" }]} totalRows={1_000_000} fetchRows={fetchRows} />)

        // ヘッダ行を含む（ARIA の行数はヘッダ行 + データ行）。
        expect(screen.getByRole("grid")).toHaveAttribute("aria-rowcount", "1000001")
    })

    it("renders the first rows in a frozen band when frozenRows is set", async () => {
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={1000}
                fetchRows={makeFetchRows(1000)}
                frozenRows={2}
            />,
        )

        // 固定バンドが描画され、先頭 2 行がその中に入る。
        const band = await waitFor(() => {
            const el = container.querySelector(".vox-frozen-band")
            if (!el) throw new Error("frozen band not rendered")
            return el as HTMLElement
        })
        await waitFor(() => {
            expect(band.textContent).toContain("r0")
            expect(band.textContent).toContain("r1")
        })
        // 固定行（r0/r1）は本体スクロール領域には重複して現れない。
        const body = container.querySelector(".vox-body") as HTMLElement
        expect(body.textContent).not.toContain("r0")
    })

    it("does not render a frozen band when frozenRows is 0", async () => {
        const { container } = render(
            <VoxSheet columns={[{ name: "A" }]} totalRows={1000} fetchRows={makeFetchRows(1000)} />,
        )
        await waitFor(() => {
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0")
        })
        expect(container.querySelector(".vox-frozen-band")).toBeNull()
    })

    const modeColumn = {
        name: "A",
        sortModes: [
            { id: "text", label: "Text" },
            { id: "num", label: "Number" },
        ],
        defaultSortMode: "text",
    }

    it("attaches the default sort mode when sorting a column with sortModes", () => {
        const onSortChange = vi.fn()
        render(
            <VoxSheet
                columns={[modeColumn]}
                totalRows={0}
                fetchRows={vi.fn().mockResolvedValue(emptyResult)}
                sort={[]}
                onSortChange={onSortChange}
            />,
        )
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        expect(onSortChange).toHaveBeenCalledWith([{ column: "A", direction: "asc", mode: "text" }])
    })

    it("lets the mode picker choose a different sort mode", () => {
        const onSortChange = vi.fn()
        render(
            <VoxSheet
                columns={[modeColumn]}
                totalRows={0}
                fetchRows={vi.fn().mockResolvedValue(emptyResult)}
                sort={[]}
                onSortChange={onSortChange}
            />,
        )
        fireEvent.click(screen.getByRole("button", { name: "Sort options: A" }))
        fireEvent.click(screen.getByRole("menuitem", { name: /Number/ }))
        expect(onSortChange).toHaveBeenCalledWith([{ column: "A", direction: "asc", mode: "num" }])
    })

    it("keeps showing data after sorting (controlled sort round-trip)", async () => {
        const Harness = () => {
            const [sort, setSort] = useState<SortSpec[]>([])
            return (
                <VoxSheet
                    columns={[{ name: "A" }, { name: "B" }]}
                    totalRows={1000}
                    fetchRows={makeFetchRows(1000)}
                    sort={sort}
                    onSortChange={setSort}
                />
            )
        }
        const { container } = render(<Harness />)
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        // ヘッダの Sort ボタンで並べ替え → controlled sort 更新 → 再取得後もデータが出る
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
    })

    it("keeps showing data after sorting with a slow, abort-respecting fetch", async () => {
        // 本物のデモに近い fetchRows: 遅延あり＋AbortSignal で reject する。
        const slowFetch: FetchRowsFn = (query, signal) =>
            new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    const count = Math.min(query.limit, 1000 - query.offset)
                    resolve({
                        data: Array.from({ length: count }, (_, i) => [`r${query.offset + i}`]),
                        ids: Array.from({ length: count }, (_, i) => query.offset + i + 1),
                        ordinals: Array.from({ length: count }, (_, i) => query.offset + i + 1),
                        total: 1000,
                    })
                }, 30)
                signal.addEventListener("abort", () => {
                    clearTimeout(timer)
                    reject(new DOMException("Aborted", "AbortError"))
                })
            })
        const Harness = () => {
            const [sort, setSort] = useState<SortSpec[]>([])
            return (
                <VoxSheet
                    columns={[
                        {
                            name: "A",
                            sortModes: [
                                { id: "text", label: "Text" },
                                { id: "numeric", label: "Numeric" },
                            ],
                            defaultSortMode: "text",
                        },
                        { name: "B" },
                    ]}
                    totalRows={1000}
                    fetchRows={slowFetch}
                    sort={sort}
                    onSortChange={setSort}
                />
            )
        }
        const { container } = render(<Harness />)
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        await waitFor(
            () => expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
            { timeout: 2000 },
        )
    })

    it("shows a loading indicator while a sort refetch is in flight (not blank)", async () => {
        let calls = 0
        const fetchRows: FetchRowsFn = async () => {
            calls += 1
            if (calls === 1) return { data: [["v0"]], ids: [1], ordinals: [1], total: 1000 }
            return new Promise<FetchResult>(() => {}) // 2回目以降は解決しない＝取得中を再現
        }
        const Harness = () => {
            const [sort, setSort] = useState<SortSpec[]>([])
            return (
                <VoxSheet
                    columns={[{ name: "A" }]}
                    totalRows={1000}
                    fetchRows={fetchRows}
                    sort={sort}
                    onSortChange={setSort}
                    labels={{ loading: "LOADING_NOW" }}
                />
            )
        }
        const { container } = render(<Harness />)
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("v0"),
        )
        // ソート → 再取得が始まり行が破棄される。空白ではなくローディングが出る。
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        await waitFor(() => expect(screen.getByText("LOADING_NOW")).toBeInTheDocument())
    })

    it("keeps a frozen row populated after sorting", async () => {
        // sort の有無で値のプレフィックスを変える（u=未ソート, s=ソート済み）。
        const fetchRows: FetchRowsFn = async ({ offset, limit, sort }) => {
            const p = sort.length > 0 ? "s" : "u"
            const count = Math.min(limit, 1000 - offset)
            return {
                data: Array.from({ length: count }, (_, i) => [`${p}${offset + i}`]),
                ids: Array.from({ length: count }, (_, i) => offset + i + 1),
                ordinals: Array.from({ length: count }, (_, i) => offset + i + 1),
                total: 1000,
            }
        }
        const Harness = () => {
            const [sort, setSort] = useState<SortSpec[]>([])
            return (
                <VoxSheet
                    columns={[{ name: "A" }]}
                    totalRows={1000}
                    fetchRows={fetchRows}
                    frozenRows={1}
                    sort={sort}
                    onSortChange={setSort}
                />
            )
        }
        const { container } = render(<Harness />)
        const band = await waitFor(() => {
            const el = container.querySelector(".vox-frozen-band")
            if (!el || !el.textContent?.includes("u0")) throw new Error("frozen row not ready")
            return el as HTMLElement
        })
        // 並べ替え → 固定バンドの先頭行がソート済みデータ（s0）に更新される
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        await waitFor(() => expect(band.textContent).toContain("s0"))
        // 固定行は本体スクロール領域に重複しない（本体は s1 から）。
        const body = container.querySelector(".vox-body") as HTMLElement
        expect(body.textContent).toContain("s1")
        expect(body.textContent).not.toContain("s0")
    })

    it("renders frozen columns as sticky-positioned cells", async () => {
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }, { name: "B" }, { name: "C" }]}
                totalRows={1000}
                fetchRows={makeFetchRows(1000)}
                frozenColumns={1}
            />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        const frozen = container.querySelectorAll(".vox-cell--frozen-col")
        expect(frozen.length).toBeGreaterThan(0)
        expect((frozen[0] as HTMLElement).style.position).toBe("sticky")
    })

    it("reorders columns via header drag and drop", () => {
        const onColumnReorder = vi.fn()
        render(
            <VoxSheet
                columns={[{ name: "A" }, { name: "B" }]}
                totalRows={0}
                fetchRows={vi.fn().mockResolvedValue(emptyResult)}
                onColumnReorder={onColumnReorder}
            />,
        )
        const labelA = screen.getByText("A")
        const headerB = screen.getByRole("columnheader", { name: "B" })
        const dataTransfer = {
            setData: vi.fn(),
            getData: vi.fn(),
            effectAllowed: "",
            dropEffect: "",
        }
        fireEvent.dragStart(labelA, { dataTransfer })
        fireEvent.dragOver(headerB, { dataTransfer })
        fireEvent.drop(headerB, { dataTransfer })
        expect(onColumnReorder).toHaveBeenCalledWith(0, 1)
    })

    it("shows a count badge when a column has multiple filters", () => {
        render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={0}
                fetchRows={vi.fn().mockResolvedValue(emptyResult)}
                filters={[
                    { column: "A", operator: "=", value: 1 },
                    { column: "A", operator: "!=", value: 2 },
                ]}
                onFilterButtonClick={() => undefined}
            />,
        )
        expect(screen.getByRole("button", { name: "Filter A" }).textContent).toContain("2")
    })

    it("clears the dirty mark when a cell is reverted to its original value", async () => {
        const { container } = render(
            <VoxSheet columns={[{ name: "A" }]} totalRows={1000} fetchRows={makeFetchRows(1000)} />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        const cell = screen.getAllByRole("gridcell")[0] as HTMLElement
        const edit = (value: string) => {
            fireEvent.doubleClick(cell)
            const input = container.querySelector(".vox-cell-input") as HTMLInputElement
            fireEvent.change(input, { target: { value } })
            fireEvent.blur(input)
        }
        edit("changed")
        await waitFor(() => expect(container.querySelector(".vox-cell--dirty")).not.toBeNull())
        edit("r0") // 元値へ戻す
        await waitFor(() => expect(container.querySelector(".vox-cell--dirty")).toBeNull())
    })

    it("shows the empty state when a query returns total 0 (not blank rows)", async () => {
        // 静的な totalRows を渡しつつ、レスポンスが total:0 を返すケース（フィルタで 0 件）。
        const fetchRows: FetchRowsFn = async () => ({
            data: [],
            ids: [],
            ordinals: [],
            total: 0,
        })
        render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={1000}
                fetchRows={fetchRows}
                renderEmpty={() => <div>NO_RESULTS</div>}
            />,
        )
        // total は 1000 ではなく 0 に確定し、空状態が出る（空白行を描画しない）。
        await waitFor(() => expect(screen.getByText("NO_RESULTS")).toBeInTheDocument())
        expect(screen.getByRole("grid")).toHaveAttribute("aria-rowcount", "1")
    })

    it("does not attach a mode or show a picker for plain columns", () => {
        const onSortChange = vi.fn()
        render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={0}
                fetchRows={vi.fn().mockResolvedValue(emptyResult)}
                sort={[]}
                onSortChange={onSortChange}
            />,
        )
        expect(screen.queryByRole("button", { name: "Sort options: A" })).toBeNull()
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        expect(onSortChange).toHaveBeenCalledWith([{ column: "A", direction: "asc" }])
    })

    it("applies an explicit rowHeaderWidth to the corner and the row-number gutter", async () => {
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={10}
                fetchRows={makeFetchRows(10)}
                rowHeaderWidth={90}
            />,
        )
        const corner = container.querySelector(".vox-corner") as HTMLElement
        expect(corner.style.width).toBe("90px")
        await waitFor(() => {
            const gutter = container.querySelector(".vox-row-header") as HTMLElement | null
            expect(gutter?.style.width).toBe("90px")
        })
    })

    it("auto-fits the row-number gutter wider for larger totals", () => {
        const cornerWidth = (total: number): number => {
            const { container, unmount } = render(
                <VoxSheet
                    columns={[{ name: "A" }]}
                    totalRows={total}
                    fetchRows={makeFetchRows(total)}
                />,
            )
            const w = parseFloat(
                (container.querySelector(".vox-corner") as HTMLElement).style.width,
            )
            unmount()
            return w
        }
        // 1 億行（"100,000,000"）は小さい総数より広く、かつ欠けない幅になる。
        expect(cornerWidth(100_000_000)).toBeGreaterThan(cornerWidth(5))
    })

    it("keeps the fixed 52px gutter when autoRowHeaderWidth is false", () => {
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={100_000_000}
                fetchRows={makeFetchRows(100_000_000)}
                autoRowHeaderWidth={false}
            />,
        )
        const corner = container.querySelector(".vox-corner") as HTMLElement
        expect(corner.style.width).toBe("52px")
    })

    it("renders a blank gutter for rows whose ordinal is explicitly null", async () => {
        // 先頭行（固定ヘッダ）は ordinal=null で空欄、本体は 1 始まり。
        const fetchRows: FetchRowsFn = async ({ offset, limit }) => {
            const count = Math.max(0, Math.min(limit, 3 - offset))
            return {
                data: Array.from({ length: count }, (_, i) => [`r${offset + i}`]),
                ids: Array.from({ length: count }, (_, i) => offset + i + 1),
                ordinals: Array.from({ length: count }, (_, i) =>
                    offset + i === 0 ? null : offset + i,
                ),
                total: 3,
            }
        }
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={3}
                fetchRows={fetchRows}
                frozenRows={1}
            />,
        )
        const band = await waitFor(() => {
            const el = container.querySelector(".vox-frozen-band")
            if (!el || !el.textContent?.includes("r0")) throw new Error("frozen row not ready")
            return el as HTMLElement
        })
        // 固定ヘッダ行の gutter は空欄（テキストなし・セル自体は描画）。
        const gutter = band.querySelector(".vox-row-header") as HTMLElement
        expect(gutter.textContent).toBe("")
    })

    it("bootstraps from totalRows=0 by fetching the first chunk (quick-start pattern)", async () => {
        // README のクイックスタート同様、ホストが totalRows を useState(0) で始め、
        // FetchResult.total で同期するパターン。初回チャンクが取得されないと永久に 0 のまま。
        const { container } = render(
            <VoxSheet columns={[{ name: "A" }]} totalRows={0} fetchRows={makeFetchRows(1000)} />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        expect(screen.getByRole("grid")).toHaveAttribute("aria-rowcount", "1001")
    })

    it("replaces the sort on plain click and appends on shift+click", () => {
        const onSortChange = vi.fn()
        render(
            <VoxSheet
                columns={[{ name: "A" }, { name: "B" }]}
                totalRows={0}
                fetchRows={vi.fn().mockResolvedValue(emptyResult)}
                sort={[{ column: "A", direction: "asc" }]}
                onSortChange={onSortChange}
            />,
        )
        // 通常クリック: B だけのソートに置換される（A が第 1 キーのままにならない）。
        fireEvent.click(screen.getByRole("button", { name: "Sort B" }))
        expect(onSortChange).toHaveBeenLastCalledWith([{ column: "B", direction: "asc" }])
        // Shift+クリック: 既存ソートに追加（多列ソート）。
        fireEvent.click(screen.getByRole("button", { name: "Sort B" }), { shiftKey: true })
        expect(onSortChange).toHaveBeenLastCalledWith([
            { column: "A", direction: "asc" },
            { column: "B", direction: "asc" },
        ])
    })

    it("clears all selected cells with Delete (no editor)", async () => {
        const { container } = render(
            <VoxSheet columns={[{ name: "A" }]} totalRows={1000} fetchRows={makeFetchRows(1000)} />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        const cells = screen.getAllByRole("gridcell")
        fireEvent.mouseDown(cells[0]!)
        fireEvent.mouseEnter(cells[1]!)
        fireEvent.mouseUp(window)
        fireEvent.keyDown(screen.getByRole("grid"), { key: "Delete" })
        // 2 セルとも空になり dirty が付く。エディタは開かない。
        await waitFor(() => {
            expect(container.querySelectorAll(".vox-cell--dirty").length).toBe(2)
        })
        expect(container.querySelector(".vox-cell-input")).toBeNull()
    })

    it("edits a select column via a dropdown and commits the option value", async () => {
        const onCellChange = vi.fn()
        const fetchRows: FetchRowsFn = async () => ({
            data: [["eng"]],
            ids: [1],
            ordinals: [1],
            total: 1,
        })
        const { container } = render(
            <VoxSheet
                columns={[
                    {
                        name: "dept",
                        type: "select",
                        options: [
                            { value: "eng", label: "Engineering" },
                            { value: "sales", label: "Sales" },
                        ],
                    },
                ]}
                totalRows={1}
                fetchRows={fetchRows}
                onCellChange={onCellChange}
            />,
        )
        // 表示は label（Engineering）になる。
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("Engineering"),
        )
        const cell = screen.getAllByRole("gridcell")[0] as HTMLElement
        fireEvent.doubleClick(cell)
        const select = container.querySelector("select.vox-cell-select") as HTMLSelectElement
        expect(select).not.toBeNull()
        fireEvent.change(select, { target: { value: "sales" } })
        // 実値（"sales"）でコミットされ、表示は label（Sales）になる。
        expect(onCellChange).toHaveBeenCalledWith(expect.objectContaining({ newValue: "sales" }))
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("Sales"),
        )
    })

    it("shows an error overlay with retry when the initial fetch fails", async () => {
        let fail = true
        const fetchRows: FetchRowsFn = async ({ offset, limit }) => {
            if (fail) throw new Error("boom")
            const count = Math.min(limit, 100 - offset)
            return {
                data: Array.from({ length: count }, (_, i) => [`r${offset + i}`]),
                ids: Array.from({ length: count }, (_, i) => offset + i + 1),
                ordinals: Array.from({ length: count }, (_, i) => offset + i + 1),
                total: 100,
            }
        }
        const onError = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={100}
                fetchRows={fetchRows}
                onError={onError}
                labels={{ error: "LOAD_FAILED", retry: "RETRY_NOW" }}
            />,
        )
        await waitFor(() => expect(screen.getByText("LOAD_FAILED")).toBeInTheDocument())
        expect(onError).toHaveBeenCalled()
        // 再試行で復帰する。
        fail = false
        fireEvent.click(screen.getByRole("button", { name: "RETRY_NOW" }))
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
    })

    it("does not let a stale response poison the cache when fetchRows ignores the signal", async () => {
        // signal を無視して遅延解決する fetchRows。ソート変更（reset）後に旧レスポンスが
        // resolve しても、新しいキャッシュへ書き込まれないこと。
        const resolvers: ((r: FetchResult) => void)[] = []
        const fetchRows: FetchRowsFn = () =>
            new Promise<FetchResult>((resolve) => {
                resolvers.push(resolve)
            })
        const Harness = () => {
            const [sort, setSort] = useState<SortSpec[]>([])
            return (
                <VoxSheet
                    columns={[{ name: "A" }]}
                    totalRows={100}
                    fetchRows={fetchRows}
                    sort={sort}
                    onSortChange={setSort}
                />
            )
        }
        const { container } = render(<Harness />)
        await waitFor(() => expect(resolvers.length).toBeGreaterThan(0))
        // 取得中にソート変更 → reset（旧取得は abort 扱い）。
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        const stale = resolvers[0]!
        stale({
            data: [["STALE"]],
            ids: [1],
            ordinals: [1],
            total: 100,
        })
        // 新クエリのレスポンスを返す。
        await waitFor(() => expect(resolvers.length).toBeGreaterThan(1))
        resolvers[resolvers.length - 1]!({
            data: [["FRESH"]],
            ids: [1],
            ordinals: [1],
            total: 100,
        })
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("FRESH"),
        )
        expect(container.querySelector(".vox-body")?.textContent).not.toContain("STALE")
    })

    it("discards local edits when the controlled query (sort) changes", async () => {
        const onDirtyChange = vi.fn()
        const Harness = () => {
            const [sort, setSort] = useState<SortSpec[]>([])
            return (
                <VoxSheet
                    columns={[{ name: "A" }]}
                    totalRows={1000}
                    fetchRows={makeFetchRows(1000)}
                    sort={sort}
                    onSortChange={setSort}
                    onDirtyChange={onDirtyChange}
                />
            )
        }
        const { container } = render(<Harness />)
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        const cell = screen.getAllByRole("gridcell")[0] as HTMLElement
        fireEvent.doubleClick(cell)
        const input = container.querySelector(".vox-cell-input") as HTMLInputElement
        fireEvent.change(input, { target: { value: "edited" } })
        fireEvent.blur(input)
        await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true))
        // ソート変更 → 表示行 index が別レコードを指すため、ローカル編集は破棄される。
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
        await waitFor(() => expect(container.querySelector(".vox-cell--dirty")).toBeNull())
    })

    it("keeps the caret at the end when typing opens the editor (does not select all)", async () => {
        const { container } = render(
            <VoxSheet columns={[{ name: "A" }]} totalRows={10} fetchRows={makeFetchRows(10)} />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        const cell = screen.getAllByRole("gridcell")[0] as HTMLElement
        fireEvent.mouseDown(cell)
        // 直接入力: 打った文字が選択状態だと、次の文字で最初の 1 文字が消えてしまう。
        fireEvent.keyDown(screen.getByRole("grid"), { key: "x" })
        const typed = container.querySelector(".vox-cell-input") as HTMLInputElement
        expect(typed.value).toBe("x")
        expect(typed.selectionStart).toBe(1)
        expect(typed.selectionEnd).toBe(1)
        fireEvent.keyDown(screen.getByRole("grid"), { key: "Escape" })
        // F2 は従来どおり全選択（上書き入力）。
        fireEvent.keyDown(screen.getByRole("grid"), { key: "F2" })
        const opened = container.querySelector(".vox-cell-input") as HTMLInputElement
        expect(opened.value).toBe("r0")
        expect(opened.selectionStart).toBe(0)
        expect(opened.selectionEnd).toBe(2)
    })

    it("does not clear cells when the clipboard write fails on cut", async () => {
        const onError = vi.fn()
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={10}
                fetchRows={makeFetchRows(10)}
                onError={onError}
                platform={{ clipboard: { writeText: () => Promise.reject(new Error("denied")) } }}
            />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        fireEvent.mouseDown(screen.getAllByRole("gridcell")[0] as HTMLElement)
        fireEvent.keyDown(screen.getByRole("grid"), { key: "x", ctrlKey: true })
        await waitFor(() => expect(onError).toHaveBeenCalled())
        // 書き込めていないので消さない（消すとクリップボードにも残らずデータが失われる）。
        expect(container.querySelector(".vox-cell--dirty")).toBeNull()
        expect((screen.getAllByRole("gridcell")[0] as HTMLElement).textContent).toBe("r0")
    })

    it("keeps the original value across undo and redo", async () => {
        const { container } = render(
            <VoxSheet columns={[{ name: "A" }]} totalRows={10} fetchRows={makeFetchRows(10)} />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        const cell = screen.getAllByRole("gridcell")[0] as HTMLElement
        const edit = (value: string) => {
            fireEvent.doubleClick(cell)
            const input = container.querySelector(".vox-cell-input") as HTMLInputElement
            fireEvent.change(input, { target: { value } })
            fireEvent.blur(input)
        }
        edit("changed")
        await waitFor(() => expect(container.querySelector(".vox-cell--dirty")).not.toBeNull())
        const grid = screen.getByRole("grid")
        fireEvent.keyDown(grid, { key: "z", ctrlKey: true })
        await waitFor(() => expect(container.querySelector(".vox-cell--dirty")).toBeNull())
        fireEvent.keyDown(grid, { key: "y", ctrlKey: true })
        await waitFor(() => expect(container.querySelector(".vox-cell--dirty")).not.toBeNull())
        // Redo 後も元値が分かっているので、戻せば dirty は解除される。
        edit("r0")
        await waitFor(() => expect(container.querySelector(".vox-cell--dirty")).toBeNull())
    })

    it("keeps sort and filter buttons available in readOnly", () => {
        render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={0}
                fetchRows={vi.fn().mockResolvedValue(emptyResult)}
                readOnly
                sort={[]}
                onSortChange={() => undefined}
                onFilterButtonClick={() => undefined}
            />,
        )
        // 並べ替え・絞り込みは読み取り操作なので readOnly でも使える。
        expect(screen.getByRole("button", { name: "Sort A" })).toBeInTheDocument()
        expect(screen.getByRole("button", { name: "Filter A" })).toBeInTheDocument()
    })

    it("keeps the editor open when validate rejects the value", async () => {
        const notify = vi.fn().mockReturnValue("id")
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A", validate: () => "NG" }]}
                totalRows={10}
                fetchRows={makeFetchRows(10)}
                platform={{ notify }}
            />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        const cell = screen.getAllByRole("gridcell")[0] as HTMLElement
        fireEvent.doubleClick(cell)
        const input = container.querySelector(".vox-cell-input") as HTMLInputElement
        fireEvent.change(input, { target: { value: "bad" } })
        fireEvent.blur(input)
        expect(notify).toHaveBeenCalledWith("error", "NG")
        // 入力内容を残したままエディタは開いている（Excel 同様、直せる）。
        const stillOpen = container.querySelector(".vox-cell-input") as HTMLInputElement
        expect(stillOpen).not.toBeNull()
        expect(stillOpen.value).toBe("bad")
        expect(container.querySelector(".vox-cell--dirty")).toBeNull()
    })

    it("notifies when pasted data does not fit in the sheet", async () => {
        const notify = vi.fn().mockReturnValue("id")
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={1}
                fetchRows={makeFetchRows(1)}
                platform={{ notify }}
                labels={{ pasteClipped: "CLIPPED" }}
            />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        fireEvent.mouseDown(screen.getAllByRole("gridcell")[0] as HTMLElement)
        fireEvent.paste(screen.getByRole("grid"), {
            clipboardData: { getData: () => "a\nb\nc" },
        })
        // 3 行のうち 1 行しか入らないので、黙って捨てずに知らせる。
        expect(notify).toHaveBeenCalledWith("info", "CLIPPED")
    })

    it("asks the host to append rows when pasting past the last row", async () => {
        // total を返さない fetchRows（総行数は totalRows prop が正）。
        const fetchRows: FetchRowsFn = async ({ offset, limit }) => {
            const count = Math.max(0, Math.min(limit, 100 - offset))
            return {
                data: Array.from({ length: count }, (_, i) => [`r${offset + i}`]),
                ids: Array.from({ length: count }, (_, i) => offset + i + 1),
                ordinals: Array.from({ length: count }, (_, i) => offset + i + 1),
            }
        }
        const onAppendRow = vi.fn()
        const Harness = () => {
            const [total, setTotal] = useState(2)
            return (
                <VoxSheet
                    columns={[{ name: "A" }]}
                    totalRows={total}
                    fetchRows={fetchRows}
                    onAppendRow={(atRow, count = 1) => {
                        onAppendRow(atRow, count)
                        setTotal((t) => t + count)
                    }}
                />
            )
        }
        const { container } = render(<Harness />)
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        fireEvent.mouseDown(screen.getAllByRole("gridcell")[0] as HTMLElement)
        fireEvent.paste(screen.getByRole("grid"), {
            clipboardData: { getData: () => "a\nb\nc\nd" },
        })
        // 2 行しか無いところに 4 行貼ると、不足分の追加を依頼してから全行貼り付ける。
        await waitFor(() => expect(onAppendRow).toHaveBeenCalledWith(2, 2))
        await waitFor(() => {
            const body = container.querySelector(".vox-body")?.textContent ?? ""
            expect(body).toContain("c")
            expect(body).toContain("d")
        })
        expect(container.querySelectorAll(".vox-cell--dirty").length).toBe(4)
    })

    it("clips the paste when the host cannot append rows", async () => {
        const notify = vi.fn().mockReturnValue("id")
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }]}
                totalRows={1}
                fetchRows={makeFetchRows(1)}
                platform={{ notify }}
                labels={{ pasteClipped: "CLIPPED" }}
            />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        fireEvent.mouseDown(screen.getAllByRole("gridcell")[0] as HTMLElement)
        fireEvent.paste(screen.getByRole("grid"), {
            clipboardData: { getData: () => "a\nb\nc" },
        })
        // onAppendRow が無いホストでは従来どおり切り詰めて通知する。
        await waitFor(() => expect(notify).toHaveBeenCalledWith("info", "CLIPPED"))
    })

    it("splits the selection outline across the frozen columns", async () => {
        const { container } = render(
            <VoxSheet
                columns={[{ name: "A" }, { name: "B" }, { name: "C" }]}
                totalRows={10}
                fetchRows={makeFetchRows(10)}
                frozenColumns={1}
            />,
        )
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        const cells = screen.getAllByRole("gridcell")
        fireEvent.mouseDown(cells[0]!)
        fireEvent.mouseEnter(cells[2]!)
        fireEvent.mouseUp(window)
        // 固定列にかかる部分は専用レイヤ（横スクロールで流れない）、残りは本体側に描かれる。
        const layer = container.querySelector(".vox-frozen-outline-layer")
        expect(layer).not.toBeNull()
        expect(layer!.querySelectorAll(".vox-selection-outline").length).toBe(1)
        const spacer = container.querySelector(".vox-scroll-spacer") as HTMLElement
        expect(
            Array.from(spacer.children).filter((el) =>
                el.classList.contains("vox-selection-outline"),
            ).length,
        ).toBe(1)
    })

    it("closes an open editor when the query changes", async () => {
        const Harness = () => {
            const [sort, setSort] = useState<SortSpec[]>([])
            return (
                <VoxSheet
                    columns={[{ name: "A" }]}
                    totalRows={1000}
                    fetchRows={makeFetchRows(1000)}
                    sort={sort}
                    onSortChange={setSort}
                />
            )
        }
        const { container } = render(<Harness />)
        await waitFor(() =>
            expect(container.querySelector(".vox-body")?.textContent).toContain("r0"),
        )
        fireEvent.doubleClick(screen.getAllByRole("gridcell")[0] as HTMLElement)
        expect(container.querySelector(".vox-cell-input")).not.toBeNull()
        // 並べ替えで結果セットが入れ替わると、開いたままのエディタは別レコードの上に残る。
        fireEvent.click(screen.getByRole("button", { name: "Sort A" }))
        await waitFor(() => expect(container.querySelector(".vox-cell-input")).toBeNull())
    })
})
