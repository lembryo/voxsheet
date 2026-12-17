import { afterEach, describe, expect, it, vi } from "vitest"
import { resolvePlatform, setPlatformTheme } from "./platform"

afterEach(() => {
    document.body.innerHTML = ""
    setPlatformTheme(null)
    vi.useRealTimers()
})

describe("resolvePlatform", () => {
    it("uses the host's functions when given and falls back to the defaults otherwise", () => {
        const writeText = vi.fn()
        const platform = resolvePlatform({ clipboard: { writeText } })
        expect(platform.writeText).toBe(writeText)
        expect(typeof platform.readText).toBe("function")
        expect(typeof platform.notify).toBe("function")
        expect(typeof platform.confirm).toBe("function")
        expect(typeof platform.saveFile).toBe("function")
    })
})

describe("default notify", () => {
    const { notify } = resolvePlatform()

    it("shows a toast in a container under document.body and returns its id", () => {
        const id = notify("info", "hello")
        const toast = document.getElementById(id)
        expect(toast?.textContent).toBe("hello")
        expect(toast?.className).toBe("vox-toast vox-toast--info")
        expect(toast?.parentElement?.className).toBe("vox-toast-container")
        expect(toast?.parentElement?.parentElement).toBe(document.body)
    })

    it("updates the toast with the same id instead of adding a new one", () => {
        const id = notify("loading", "loading…")
        notify("success", "done", { id })
        expect(document.querySelectorAll(".vox-toast").length).toBe(1)
        expect(document.getElementById(id)?.className).toBe("vox-toast vox-toast--success")
    })

    it("keeps loading toasts until replaced and removes others after 3 seconds", () => {
        vi.useFakeTimers()
        const loading = notify("loading", "wait")
        const info = notify("info", "fyi")
        vi.advanceTimersByTime(3000)
        expect(document.getElementById(loading)).not.toBeNull()
        expect(document.getElementById(info)).toBeNull()
    })

    it("closes a loading toast the way the grid does (same id, empty text, 1 ms)", () => {
        vi.useFakeTimers()
        const id = notify("loading", "Preparing data…")
        notify("success", "", { id, durationMs: 1 })
        vi.advanceTimersByTime(1)
        expect(document.getElementById(id)).toBeNull()
    })

    it("carries an explicit theme to the toast container", () => {
        setPlatformTheme("dark")
        notify("info", "x")
        expect(document.querySelector(".vox-toast-container")?.getAttribute("data-vox-theme")).toBe(
            "dark",
        )
        setPlatformTheme(null)
        expect(document.querySelector(".vox-toast-container")?.hasAttribute("data-vox-theme")).toBe(
            false,
        )
    })
})

describe("default confirm", () => {
    const { confirm } = resolvePlatform()

    it("resolves true on OK and removes the dialog", async () => {
        const result = confirm({ title: "T", message: "M", confirmLabel: "Yes" })
        const ok = document.querySelector<HTMLButtonElement>(".vox-btn--primary")
        expect(ok?.textContent).toBe("Yes")
        expect(document.querySelector(".vox-modal-title")?.textContent).toBe("T")
        ok?.click()
        await expect(result).resolves.toBe(true)
        expect(document.querySelector(".vox-modal-backdrop")).toBeNull()
    })

    it("resolves false on Cancel, Esc, or a click on the backdrop", async () => {
        const viaCancel = confirm({ message: "M" })
        document.querySelector<HTMLButtonElement>(".vox-btn:not(.vox-btn--primary)")?.click()
        await expect(viaCancel).resolves.toBe(false)

        const viaEsc = confirm({ message: "M" })
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
        await expect(viaEsc).resolves.toBe(false)

        const viaBackdrop = confirm({ message: "M" })
        document.querySelector<HTMLElement>(".vox-modal-backdrop")?.click()
        await expect(viaBackdrop).resolves.toBe(false)
        expect(document.querySelector(".vox-modal-backdrop")).toBeNull()
    })

    it("does not close when the dialog itself is clicked", async () => {
        const result = confirm({ message: "M" })
        document.querySelector<HTMLElement>(".vox-modal")?.click()
        expect(document.querySelector(".vox-modal-backdrop")).not.toBeNull()
        document.querySelector<HTMLButtonElement>(".vox-btn--primary")?.click()
        await expect(result).resolves.toBe(true)
    })
})
