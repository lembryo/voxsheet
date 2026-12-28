// tsc が出した型定義を、moduleResolution が node16 / nodenext のプロジェクトでも読めるようにする。
// - 相対パスの import に拡張子を付ける（無いと解決できず、型がすべて any になる）。
// - CommonJS（require）用に、同じ内容の .d.cts を作る。
// - スタイルの読み込みは型に関係しないので外す。
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

const dist = join(import.meta.dirname, "../dist")
const RELATIVE_IMPORT = /((?:from|import)\s*\(?\s*")(\.{1,2}\/[^"]+?)(")/g

const files = (await readdir(dist, { recursive: true })).filter((name) => name.endsWith(".d.ts"))
for (const name of files) {
    const path = join(dist, name)
    const source = (await readFile(path, "utf8")).replace(/^import "[^"]+\.css";\r?\n/gm, "")
    const withExtension = (ext) => source.replace(RELATIVE_IMPORT, `$1$2${ext}$3`)
    await writeFile(path, withExtension(".js"))
    await writeFile(
        path.replace(/\.d\.ts$/, ".d.cts"),
        withExtension(".cjs").replace(/\r?\n?\/\/# sourceMappingURL=.*\s*$/, "\n"),
    )
}
