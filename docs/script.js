// voxsheet docs — ナビ折りたたみ / モバイルメニュー / 右TOC生成 / スクロール追従 / コピーボタン
;(function () {
    "use strict"

    // このファイルが付け足す文言。ページの言語（<html data-lang>）に合わせる。
    var T =
        document.documentElement.getAttribute("data-lang") === "ja"
            ? { copy: "コピー", copied: "コピーしました", link: "このセクションへのリンク" }
            : { copy: "Copy", copied: "Copied", link: "Link to this section" }

    // ---------- 言語スイッチャ（/ja ↔ /en） ----------
    // 現在ページの言語を記憶（ルートの振り分けやデモが参照する）。
    try {
        var curLang = document.documentElement.getAttribute("data-lang")
        if (curLang) localStorage.setItem("voxsheet-lang", curLang)
    } catch (e) {}
    // 言語切替リンクは現在のセクション(#hash)を引き継ぎ、選択を記憶する。
    var langLinks = document.querySelectorAll("[data-lang-link]")
    langLinks.forEach(function (a) {
        a.setAttribute("data-href", a.getAttribute("href").split("#")[0])
        a.addEventListener("click", function () {
            try {
                localStorage.setItem("voxsheet-lang", a.getAttribute("data-lang"))
            } catch (e) {}
        })
    })
    function syncLangLinks() {
        langLinks.forEach(function (a) {
            a.setAttribute("href", a.getAttribute("data-href") + location.hash)
        })
    }
    syncLangLinks()
    window.addEventListener("hashchange", syncLangLinks)

    // ---------- モバイルメニュー ----------
    var sidebar = document.getElementById("sidebar")
    var backdrop = document.getElementById("backdrop")
    var menuToggle = document.getElementById("menuToggle")

    function setMenu(open) {
        sidebar.classList.toggle("open", open)
        backdrop.classList.toggle("show", open)
        menuToggle.setAttribute("aria-expanded", String(open))
    }
    function closeMenu() {
        setMenu(false)
    }
    menuToggle.addEventListener("click", function () {
        setMenu(!sidebar.classList.contains("open"))
    })
    backdrop.addEventListener("click", closeMenu)
    document.addEventListener("keydown", function (e) {
        if (e.key !== "Escape" || !sidebar.classList.contains("open")) return
        closeMenu()
        menuToggle.focus()
    })

    // ---------- サイドバーのグループ折りたたみ ----------
    var groupTitles = document.querySelectorAll(".sidebar .group-title")
    groupTitles.forEach(function (btn) {
        btn.addEventListener("click", function () {
            btn.parentElement.classList.toggle("collapsed")
        })
    })

    // サイドバーのリンク押下でモバイルメニューを閉じる
    document.querySelectorAll(".sidebar a").forEach(function (a) {
        a.addEventListener("click", closeMenu)
    })

    // ---------- コードブロックの言語タグ + コピーボタン ----------
    document.querySelectorAll("pre").forEach(function (pre) {
        var lang = pre.getAttribute("data-lang")
        if (lang) {
            var tag = document.createElement("span")
            tag.className = "lang-tag"
            tag.textContent = lang
            pre.appendChild(tag)
        }
        var btn = document.createElement("button")
        btn.className = "copy-btn"
        btn.type = "button"
        btn.textContent = T.copy
        btn.addEventListener("click", function () {
            var code = pre.querySelector("code")
            var text = code ? code.textContent : pre.textContent
            navigator.clipboard.writeText(text).then(function () {
                btn.textContent = T.copied
                btn.classList.add("copied")
                setTimeout(function () {
                    btn.textContent = T.copy
                    btn.classList.remove("copied")
                }, 1500)
            })
        })
        pre.appendChild(btn)
    })

    // ---------- 見出しにアンカーリンクを付与 ----------
    // 節の最初の見出しは節の id を指す。2 つ目以降は HTML で付けた見出し自身の id を指す
    //（どれも節の id にすると、id が重複し、右 TOC で同時に光ってしまう）。
    var headings = []
    document.querySelectorAll(".content h2, .content h3").forEach(function (h) {
        var section = h.closest("section")
        var id = h.id || (section && section.id)
        if (!id) return
        // アンカー記号(#)を足す前に、右 TOC で使う文字を取っておく
        headings.push({ el: h, id: id, section: section.id, text: h.textContent.trim() })
        var a = document.createElement("a")
        a.className = "anchor-h"
        a.href = "#" + id
        a.textContent = "#"
        a.setAttribute("aria-label", T.link)
        h.appendChild(a)
    })

    // ---------- 右TOCを見出しから生成 ----------
    var tocList = document.getElementById("tocList")
    var tocLinks = []
    headings.forEach(function (h) {
        var li = document.createElement("li")
        li.className = h.el.tagName === "H3" ? "lvl-3" : "lvl-2"
        var a = document.createElement("a")
        a.href = "#" + h.id
        a.textContent = h.text
        a.setAttribute("data-target", h.id)
        li.appendChild(a)
        tocList.appendChild(li)
        tocLinks.push(a)
    })

    // ---------- スクロール追従（サイドバー + 右TOC のアクティブ表示） ----------
    var sidebarLinks = Array.prototype.slice.call(
        document.querySelectorAll(".sidebar a[href^='#']"),
    )

    var toc = document.getElementById("toc")
    var active = null
    function setActive(h) {
        if (h === active) return
        active = h
        tocLinks.forEach(function (a) {
            a.classList.toggle("active", a.getAttribute("data-target") === h.id)
        })
        // 左のメニューには節しか無いので、小見出しを読んでいる間も節を光らせる
        sidebarLinks.forEach(function (a) {
            a.classList.toggle("active", a.getAttribute("href") === "#" + h.section)
        })
        // アクティブな TOC 項目を可視域へ。scrollIntoView は本文のスクロールまで動かすことがあるので使わない
        var link = tocList.querySelector("a.active")
        var linkBox = link.getBoundingClientRect()
        var tocBox = toc.getBoundingClientRect()
        if (linkBox.top < tocBox.top) toc.scrollTop += linkBox.top - tocBox.top
        else if (linkBox.bottom > tocBox.bottom) toc.scrollTop += linkBox.bottom - tocBox.bottom
    }

    // 画面の上端（ヘッダの少し下）をまたいだ最後の見出しを、いま読んでいる場所とみなす。
    function updateActive() {
        var line = 140
        var current = headings[0]
        headings.forEach(function (h) {
            if (h.el.getBoundingClientRect().top <= line) current = h
        })
        // 一番下まで来ると、末尾の節は上端まで届かない。リンクで飛んだ先か、最後の見出しを選ぶ
        var root = document.documentElement
        if (window.innerHeight + window.scrollY >= root.scrollHeight - 2) {
            var below = headings.slice(headings.indexOf(current) + 1)
            current =
                below.filter(function (h) {
                    return "#" + h.id === location.hash
                })[0] ||
                below.pop() ||
                current
        }
        setActive(current)
    }
    var queued = false
    function queueUpdate() {
        if (queued) return
        queued = true
        requestAnimationFrame(function () {
            queued = false
            updateActive()
        })
    }
    window.addEventListener("scroll", queueUpdate, { passive: true })
    window.addEventListener("resize", queueUpdate)
    window.addEventListener("hashchange", queueUpdate)
    updateActive()
})()
