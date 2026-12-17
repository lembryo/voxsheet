import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { resolve } from "node:path"

export default defineConfig({
    plugins: [react()],
    build: {
        lib: {
            entry: resolve(import.meta.dirname, "src/index.ts"),
            name: "VoxSheet",
            fileName: (format) => (format === "es" ? "index.js" : "index.cjs"),
            formats: ["es", "cjs"],
            // 出力 CSS 名を固定する（package.json の exports "./styles.css" が指す先）。
            cssFileName: "voxsheet",
        },
        rolldownOptions: {
            external: ["react", "react-dom", "react/jsx-runtime"],
            output: {
                globals: {
                    react: "React",
                    "react-dom": "ReactDOM",
                    "react/jsx-runtime": "jsxRuntime",
                },
            },
        },
        sourcemap: true,
        emptyOutDir: true,
    },
})
