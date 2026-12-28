import type { ConfirmOptions, PlatformAdapter, ToastKind } from "./types"

/**
 * 解決済みプラットフォーム。各メソッドは常に存在する（未指定は web 既定にフォールバック）。
 */
export type ResolvedPlatform = {
    readText: () => Promise<string>
    writeText: (text: string) => Promise<void>
    notify: (
        kind: ToastKind,
        message: string,
        opts?: { id?: string; durationMs?: number },
    ) => string
    confirm: (opts: ConfirmOptions) => Promise<boolean>
    saveFile: (opts: {
        suggestedName: string
        mimeType?: string
        data: string | Blob
    }) => Promise<void>
}

const hasDom = (): boolean => typeof document !== "undefined"

// --- テーマ連携 -------------------------------------------------------------
// トースト/モーダルは document.body 直下に生成されるため .vox-sheet の CSS 変数が届かない。
// VoxSheet が明示テーマ（light/dark）を設定した場合はここに記録し、生成する要素へ
// data-vox-theme を付与して CSS で追従させる（null = system。メディアクエリに委ねる）。

let dialogSeq = 0
let platformTheme: "light" | "dark" | null = null

/** VoxSheet の theme prop を内蔵トースト/モーダルへ伝える（内部 API）。 */
export const setPlatformTheme = (theme: "light" | "dark" | null): void => {
    platformTheme = theme
    if (!hasDom()) return
    const container = document.querySelector<HTMLElement>(".vox-toast-container")
    if (container) applyPlatformTheme(container)
}

const applyPlatformTheme = (el: HTMLElement): void => {
    if (platformTheme) el.setAttribute("data-vox-theme", platformTheme)
    else el.removeAttribute("data-vox-theme")
}

// --- 既定クリップボード（navigator.clipboard） ---

const defaultReadText = async (): Promise<string> => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
        return navigator.clipboard.readText()
    }
    throw new Error("Clipboard is not available")
}

/**
 * navigator.clipboard が使えない環境（https でない社内サイトなど）向けの書き込み。
 * 書けたら true。
 */
const copyWithCommand = (text: string): boolean => {
    if (!hasDom() || typeof document.execCommand !== "function") return false
    const focused = document.activeElement
    const area = document.createElement("textarea")
    area.value = text
    area.style.cssText = "position:fixed;top:0;left:0;opacity:0"
    document.body.appendChild(area)
    area.focus({ preventScroll: true })
    area.select()
    try {
        return document.execCommand("copy")
    } catch {
        return false
    } finally {
        area.remove()
        if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
    }
}

const defaultWriteText = async (text: string): Promise<void> => {
    let reason: unknown = new Error("Clipboard is not available")
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text)
            return
        } catch (error) {
            // iframe の中など、許可されていない環境でも、下の方法なら書けることがある。
            reason = error
        }
    }
    // 黙って成功扱いにすると、切り取りで値だけが消えてしまう。
    if (!copyWithCommand(text)) throw reason
}

// --- 既定トースト（vox- スタイルの最小内蔵 DOM 実装） ---

let toastSeq = 0
/** トースト id ごとの「自動で消す」タイマー。同じ id を更新したら掛け直す。 */
const toastTimers = new Map<string, number>()

const ensureToastContainer = (): HTMLElement | null => {
    if (!hasDom()) return null
    let el = document.querySelector<HTMLElement>(".vox-toast-container")
    if (!el) {
        el = document.createElement("div")
        el.className = "vox-toast-container"
        // 読み上げソフトに、増えたお知らせを伝える。
        el.setAttribute("role", "status")
        el.setAttribute("aria-live", "polite")
        document.body.appendChild(el)
    }
    applyPlatformTheme(el)
    return el
}

const defaultNotify = (
    kind: ToastKind,
    message: string,
    opts?: { id?: string; durationMs?: number },
): string => {
    const container = ensureToastContainer()
    const id = opts?.id ?? `vox-toast-${++toastSeq}`
    if (!container) return id

    let toast = document.getElementById(id)
    if (!toast) {
        toast = document.createElement("div")
        toast.id = id
        toast.addEventListener("click", () => document.getElementById(id)?.remove())
        container.appendChild(toast)
    }
    toast.className = `vox-toast vox-toast--${kind}`
    toast.textContent = message

    const duration = opts?.durationMs ?? (kind === "loading" ? 0 : 3000)
    window.clearTimeout(toastTimers.get(id))
    toastTimers.delete(id)
    if (duration > 0) {
        const timer = window.setTimeout(() => {
            toastTimers.delete(id)
            toast?.remove()
        }, duration)
        toastTimers.set(id, timer)
    }
    return id
}

// --- 既定確認ダイアログ（vox- スタイルの最小内蔵モーダル） ---

const defaultConfirm = (opts: ConfirmOptions): Promise<boolean> => {
    if (!hasDom()) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
        const previousFocus = document.activeElement
        const dialogId = `vox-dialog-${++dialogSeq}`
        const backdrop = document.createElement("div")
        backdrop.className = "vox-modal-backdrop"
        applyPlatformTheme(backdrop)

        const modal = document.createElement("div")
        modal.className = "vox-modal"
        modal.setAttribute("role", "dialog")
        modal.setAttribute("aria-modal", "true")

        const close = (result: boolean) => {
            document.removeEventListener("keydown", onKeyDown)
            backdrop.remove()
            if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true })
            resolve(result)
        }
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault()
                close(false)
            } else if (e.key === "Tab") {
                // 開いている間は、背後へフォーカスが抜けないように 2 つのボタンの間で回す。
                e.preventDefault()
                if (document.activeElement === ok) cancel.focus()
                else ok.focus()
            }
        }
        document.addEventListener("keydown", onKeyDown)

        if (opts.title) {
            const title = document.createElement("div")
            title.className = "vox-modal-title"
            title.textContent = opts.title
            title.id = `${dialogId}-title`
            modal.setAttribute("aria-labelledby", title.id)
            modal.appendChild(title)
        }
        const body = document.createElement("div")
        body.className = "vox-modal-body"
        body.textContent = opts.message
        body.id = `${dialogId}-body`
        modal.setAttribute("aria-describedby", body.id)
        modal.appendChild(body)

        const footer = document.createElement("div")
        footer.className = "vox-modal-footer"
        const cancel = document.createElement("button")
        cancel.className = "vox-btn"
        cancel.textContent = opts.cancelLabel ?? "Cancel"
        cancel.onclick = () => close(false)
        const ok = document.createElement("button")
        ok.className = "vox-btn vox-btn--primary"
        ok.textContent = opts.confirmLabel ?? "OK"
        ok.onclick = () => close(true)
        footer.append(cancel, ok)
        modal.appendChild(footer)

        backdrop.appendChild(modal)
        backdrop.onclick = (e) => {
            if (e.target === backdrop) close(false)
        }
        document.body.appendChild(backdrop)
        ok.focus()
    })
}

// --- 既定ファイル保存（ブラウザダウンロード） ---

const defaultSaveFile = async (opts: {
    suggestedName: string
    mimeType?: string
    data: string | Blob
}): Promise<void> => {
    if (!hasDom()) return
    const blob =
        typeof opts.data === "string"
            ? new Blob([opts.data], { type: opts.mimeType ?? "text/plain" })
            : opts.data
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = opts.suggestedName
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
}

/** props の platform を web 既定とマージして解決する。 */
export const resolvePlatform = (platform?: PlatformAdapter): ResolvedPlatform => ({
    readText: platform?.clipboard?.readText ?? defaultReadText,
    writeText: platform?.clipboard?.writeText ?? defaultWriteText,
    notify: platform?.notify ?? defaultNotify,
    confirm: platform?.confirm ?? defaultConfirm,
    saveFile: platform?.saveFile ?? defaultSaveFile,
})
