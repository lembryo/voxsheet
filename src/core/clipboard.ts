import type { Rect } from "./range"

/** 1 セルをエスケープする（区切り文字/改行/引用符を含む場合はダブルクオートで囲む）。 */
const escapeCell = (text: string, delimiter: string): string => {
    if (text.includes(delimiter) || /[\n\r"]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`
    }
    return text
}

const shareRows = (rects: Rect[]): boolean =>
    rects.every((rect) => rect.r1 === rects[0]?.r1 && rect.r2 === rects[0]?.r2)
const shareColumns = (rects: Rect[]): boolean =>
    rects.every((rect) => rect.c1 === rects[0]?.c1 && rect.c2 === rects[0]?.c2)

/** すべての範囲を 1 つの表につなげられるか（行か列がそろっているか）。 */
export const canJoinRects = (rects: Rect[]): boolean => shareRows(rects) || shareColumns(rects)

/**
 * 選択レンジ群から区切りテキスト（TSV/CSV）を生成する。
 * - 複数レンジで行範囲が一致 → 列方向に連結
 * - 列範囲が一致 → 行方向に連結
 * - それ以外 → アクティブレンジ（末尾）のみ
 */
const buildDelimited = (
    rects: Rect[],
    getValue: (row: number, col: number) => string,
    delimiter: string,
): string => {
    if (rects.length === 0) return ""

    const rectToLines = (rect: Rect): string[] => {
        const lines: string[] = []
        for (let r = rect.r1; r <= rect.r2; r++) {
            const cells: string[] = []
            for (let c = rect.c1; c <= rect.c2; c++) {
                cells.push(escapeCell(getValue(r, c), delimiter))
            }
            lines.push(cells.join(delimiter))
        }
        return lines
    }

    if (rects.length > 1) {
        const first = rects[0]!
        if (shareRows(rects)) {
            const sorted = [...rects].sort((a, b) => a.c1 - b.c1)
            const lines: string[] = []
            for (let r = first.r1; r <= first.r2; r++) {
                const cells: string[] = []
                for (const rect of sorted) {
                    for (let c = rect.c1; c <= rect.c2; c++) {
                        cells.push(escapeCell(getValue(r, c), delimiter))
                    }
                }
                lines.push(cells.join(delimiter))
            }
            return lines.join("\n")
        }
        if (shareColumns(rects)) {
            const sorted = [...rects].sort((a, b) => a.r1 - b.r1)
            return sorted.flatMap(rectToLines).join("\n")
        }
    }

    return rectToLines(rects[rects.length - 1]!).join("\n")
}

/** Excel 互換のタブ区切りテキスト（クリップボード用）。 */
export const buildTsv = (rects: Rect[], getValue: (row: number, col: number) => string): string => {
    if (rects.length === 0) return ""
    const text = buildDelimited(rects, getValue, "\t")
    // 最後の行が空セル 1 つだけだと、改行が無ければ行として読み戻せない。
    return text === "" || text.endsWith("\n") ? `${text}\n` : text
}

/**
 * 位置 start の引用符で始まるセルを読む。閉じる引用符の直後が区切り・改行・末尾でなければ、
 * 囲みではなくただの文字（例: `"A" 級`）なので null を返す。
 */
const readQuotedCell = (text: string, start: number): { value: string; next: number } | null => {
    let value = ""
    let i = start + 1
    while (i < text.length) {
        const quote = text.indexOf('"', i)
        if (quote < 0) return null
        value += text.slice(i, quote)
        const after = text[quote + 1]
        if (after === '"') {
            value += '"'
            i = quote + 2
            continue
        }
        const closed = after === undefined || after === "\t" || after === "\n" || after === "\r"
        return closed ? { value, next: quote + 1 } : null
    }
    return null
}

/** CSV テキスト（エクスポート用）。getName を渡すと、先頭に列名の行を付ける。 */
export const buildCsv = (
    rects: Rect[],
    getValue: (row: number, col: number) => string,
    getName?: (col: number) => string,
): string => {
    const body = buildDelimited(rects, getValue, ",")
    if (!getName) return body
    const heading = rects.map((rect) => ({ ...rect, r1: 0, r2: 0 }))
    return `${buildDelimited(heading, (_r, c) => getName(c), ",")}\n${body}`
}

/**
 * TSV/Excel 形式のクリップボードテキストを 2 次元配列にパースする。
 * ダブルクオートで囲まれたセル内のタブ・改行・"" を正しく扱う。囲みとみなすのはセルの先頭に
 * ある引用符だけなので、`5" pipe` のような値はそのまま読む。
 */
export const parseTsv = (text: string): string[][] => {
    const rows: string[][] = []
    let row: string[] = []
    let cell = ""
    // セルの先頭にいるか（引用符を囲みとみなすかの判定に使う）。
    let atCellStart = true
    let i = 0

    const pushCell = () => {
        row.push(cell)
        cell = ""
        atCellStart = true
    }
    const pushRow = () => {
        pushCell()
        rows.push(row)
        row = []
    }

    while (i < text.length) {
        const ch = text[i]!
        if (ch === '"' && atCellStart) {
            const quoted = readQuotedCell(text, i)
            if (quoted) {
                cell = quoted.value
                atCellStart = false
                i = quoted.next
                continue
            }
        }
        if (ch === "\t") {
            pushCell()
            i++
            continue
        }
        if (ch === "\n" || ch === "\r") {
            // \r\n はまとめて 1 改行として扱う
            if (ch === "\r" && text[i + 1] === "\n") i++
            pushRow()
            i++
            continue
        }
        cell += ch
        atCellStart = false
        i++
    }
    // 末尾セル/行の確定（末尾が空でない場合のみ行を作る）
    if (!atCellStart || row.length > 0) pushRow()
    return rows
}
