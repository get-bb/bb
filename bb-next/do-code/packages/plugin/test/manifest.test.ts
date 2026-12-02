import { describe, expect, it } from "vitest"
import { parseManifest } from "../src/index.ts"

const withUi = (entry: Record<string, unknown>) => ({ id: "demo", contributes: { ui: [entry] } })
const withRow = (template: unknown) => ({
  id: "demo",
  contributes: { rows: [{ kind: "report", template }] },
})

describe("what a manifest adds to the app", () => {
  it("takes an item the app draws: a label, an icon, when to show it and what it runs", () => {
    const manifest = parseManifest(
      withUi({
        slot: "thread.action",
        id: "reset",
        label: "Reset tally",
        icon: "Undo",
        run: "reset",
        when: { threadKind: "chat", status: ["idle", "error"], private: false },
      }),
    )
    expect(manifest.contributes?.ui?.[0]).toMatchObject({
      run: "reset",
      when: { threadKind: "chat", status: ["idle", "error"] },
    })
  })

  it("takes a page for the side panel and for the settings", () => {
    for (const slot of ["sidePanel.tab", "settings.page"]) {
      expect(() => parseManifest(withUi({ slot, id: "page", frame: "./page.html" }))).not.toThrow()
    }
  })

  it("refuses an item with nothing to run, and a page with no file", () => {
    expect(() => parseManifest(withUi({ slot: "thread.action", id: "a", label: "A" }))).toThrow(
      /needs a `run`/,
    )
    expect(() => parseManifest(withUi({ slot: "composer.menu", id: "a", run: "go" }))).toThrow(
      /needs a `label`/,
    )
    expect(() =>
      parseManifest(
        withUi({ slot: "message.action", id: "a", label: "A", run: "go", frame: "./a.html" }),
      ),
    ).toThrow(/cannot have a `frame`/)
    expect(() => parseManifest(withUi({ slot: "settings.page", id: "a", label: "A" }))).toThrow(
      /needs a `frame`/,
    )
  })

  it("takes the slots outside a thread, each in its own form", () => {
    const manifest = parseManifest({
      id: "demo",
      contributes: {
        ui: [
          { slot: "command", id: "c", label: "Do it", icon: "Zap", run: "go" },
          { slot: "nav.item", id: "page", label: "Page", frame: "./a.html" },
          { slot: "nav.item", id: "ping", label: "Ping", run: "ping" },
          { slot: "banner", id: "b", label: "Heads up", when: { status: "idle" } },
          { slot: "banner", id: "b2", label: "Heads up", run: "fix", icon: "Zap" },
          { slot: "home", id: "h", label: "Board", frame: "./a.html" },
        ],
      },
    })
    expect(manifest.contributes?.ui?.map((entry) => entry.slot)).toEqual([
      "command",
      "nav.item",
      "nav.item",
      "banner",
      "banner",
      "home",
    ])
  })

  it("refuses those slots in a form that is not theirs", () => {
    expect(() => parseManifest(withUi({ slot: "command", id: "c", label: "C" }))).toThrow(
      /needs a `run`/,
    )
    expect(() => parseManifest(withUi({ slot: "nav.item", id: "n", label: "N" }))).toThrow(
      /either a `frame`/,
    )
    expect(() =>
      parseManifest(
        withUi({ slot: "nav.item", id: "n", label: "N", frame: "./a.html", run: "go" }),
      ),
    ).toThrow(/either a `frame`/)
    expect(() =>
      parseManifest(withUi({ slot: "banner", id: "b", label: "B", frame: "./a.html" })),
    ).toThrow(/cannot have a `frame`/)
    expect(() => parseManifest(withUi({ slot: "banner", id: "b", run: "go" }))).toThrow(
      /needs a `label`/,
    )
    expect(() => parseManifest(withUi({ slot: "home", id: "h", label: "H" }))).toThrow(
      /needs a `frame`/,
    )
    expect(() => parseManifest(withUi({ slot: "home", id: "h", label: "H", run: "go" }))).toThrow(
      /needs a `frame`/,
    )
  })

  it("takes a nav item's badge: one of its own operations that only reads, beside the workspace", () => {
    const nav = { slot: "nav.item", id: "cc", label: "Command Center", frame: "./a.html" }
    const manifest = parseManifest({
      id: "demo",
      contributes: {
        operations: [{ name: "unread", kind: "read" }],
        ui: [{ ...nav, badge: "unread" }],
      },
    })
    expect(manifest.contributes?.ui?.[0]?.badge).toBe("unread")
    const withOps = (operations: unknown[], entry: object) => ({
      id: "demo",
      contributes: { operations, ui: [entry] },
    })
    expect(() => parseManifest(withOps([], { ...nav, badge: "unread" }))).toThrow(
      /not one of its `operations`/,
    )
    // A bare name is a write, and so is one with no `kind`.
    expect(() => parseManifest(withOps(["unread"], { ...nav, badge: "unread" }))).toThrow(
      /not an operation of kind `read`/,
    )
    expect(() =>
      parseManifest(withOps([{ name: "unread", kind: "write" }], { ...nav, badge: "unread" })),
    ).toThrow(/not an operation of kind `read`/)
    expect(() =>
      parseManifest(
        withOps([{ name: "unread", kind: "read", scope: "thread" }], { ...nav, badge: "unread" }),
      ),
    ).toThrow(/beside a thread/)
    expect(() =>
      parseManifest(
        withOps([{ name: "unread", kind: "read" }], {
          slot: "sidePanel.tab",
          id: "t",
          frame: "./a.html",
          badge: "unread",
        }),
      ),
    ).toThrow(/only a `nav.item` can have a `badge`/)
    expect(() =>
      parseManifest(withOps([{ name: "unread", kind: "read" }], { ...nav, badge: "not a name" })),
    ).toThrow()
  })

  it("takes a row's status as a place to fill", () => {
    const manifest = parseManifest(withRow({ title: "Build", status: "{{state}}" }))
    expect(manifest.contributes?.rows?.[0]?.template.status).toBe("{{state}}")
    expect(() => parseManifest(withRow({ status: 3 }))).toThrow()
  })

  it("refuses a condition that is not one of the few it knows", () => {
    const item = { slot: "thread.action", id: "a", label: "A", run: "go" }
    expect(() => parseManifest(withUi({ ...item, when: { status: "sleeping" } }))).toThrow()
    expect(() => parseManifest(withUi({ ...item, when: { threadKind: ["chat", 1] } }))).toThrow()
    expect(() => parseManifest(withUi({ ...item, when: { expr: "1 + 1" } }))).toThrow()
    expect(() => parseManifest(withUi({ ...item, when: "status == idle" }))).toThrow()
    expect(() => parseManifest(withUi({ ...item, run: "" }))).toThrow()
  })

  it("takes a row template in its fixed vocabulary", () => {
    const manifest = parseManifest(
      withRow({
        title: "{{words}} words",
        fields: [{ label: "By", value: "{{who.name}}" }],
        markdown: "**{{note}}**",
        code: { text: "{{source}}", language: "ts" },
        diff: { patch: "{{patch}}" },
        actions: [{ label: "Reset", run: "reset" }],
      }),
    )
    expect(manifest.contributes?.rows?.[0]?.template.title).toBe("{{words}} words")
  })

  it("refuses a row template with anything else in it", () => {
    expect(() => parseManifest(withRow({ html: "<b>{{note}}</b>" }))).toThrow()
    expect(() => parseManifest(withRow({ title: 3 }))).toThrow()
    expect(() => parseManifest(withRow({ actions: [{ label: "Go" }] }))).toThrow()
    expect(() => parseManifest(withRow({ fields: [{ label: "A" }] }))).toThrow()
    expect(() =>
      parseManifest({ id: "demo", contributes: { rows: [{ kind: "a.b", template: {} }] } }),
    ).toThrow()
  })
})
