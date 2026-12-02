import { contract, event, op, Type } from "@do-code/plugin"
import type { ThreadPanel } from "@do-code/protocol"

/** The most a page may weigh, as UTF-8: a visual in the timeline, or a panel beside the thread. */
export const MAX_PAGE_BYTES = 512 * 1024
export const MAX_PAGE_TITLE = 120
/** How many visuals a thread keeps. One more is refused, with a reason the model can act on. */
export const MAX_VISUALS = 200
/** How many panels can be pinned beside one thread at a time. */
export const MAX_PANELS = 8
/** A panel's id: the agent's own name for it. */
export const PANEL_ID = "^[a-z][a-z0-9-]{0,39}$"

/** The frame a visual gets where the agent names no height, and the limits on one it names. */
export const VISUAL_DEFAULT_HEIGHT = 480
export const VISUAL_MIN_HEIGHT = 80
export const VISUAL_MAX_HEIGHT = 2000

/**
 * What a page the agent wrote is served under, wherever it is served: its scripts and styles
 * run, and it can reach nothing. No request leaves it, no form is sent, and inside the frame's
 * sandbox it has an origin of its own, so the app's page, the person's session and storage are
 * out of its reach. It is the policy a plugin's page is framed with, with no host for media.
 */
export const PAGE_CONTENT_POLICY = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ")

/** A visual as lists and the tool's result tell of it: everything but the page. */
export type VisualSummary = {
  id: string
  title: string
  /** The frame's height in CSS pixels: the page is fitted up to it and scrolls past it. */
  height: number
  bytes: number
  createdAt: number
}

const VisualShape = Type.Unsafe<VisualSummary>(Type.Any())
const PanelShape = Type.Unsafe<ThreadPanel>(Type.Any())

/** Pages in the timeline: each one HTML document the agent wrote, kept with its thread. */
export const visuals = contract("visuals", {
  list: op({
    scope: "thread",
    audit: false,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ visuals: Type.Array(VisualShape) }),
    description: "The pages a thread's agent has drawn in its timeline",
    doors: { http: { method: "GET", path: "/visuals/:threadId" } },
  }),
  /**
   * One page, for whoever shows it. It is the agent's document as it wrote it: the frame's
   * theme is the client's to add, and `contentSecurityPolicy` is what to serve or frame it under.
   */
  get: op({
    scope: "thread",
    audit: false,
    input: Type.Object({ threadId: Type.String(), id: Type.String({ maxLength: 64 }) }),
    output: Type.Object({
      id: Type.String(),
      title: Type.String(),
      height: Type.Number(),
      html: Type.String(),
      contentSecurityPolicy: Type.String(),
    }),
    description: "A page a thread's agent drew, to show in a frame that can reach nothing",
    doors: { http: { method: "GET", path: "/visuals/:threadId/:id" } },
  }),
})

/** Pages pinned beside a thread: the thread's own, the same for everyone in it. */
export const panels = contract("panels", {
  list: op({
    scope: "thread",
    audit: false,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ panels: Type.Array(PanelShape) }),
    description: "The pages pinned beside a thread",
    doors: { http: { method: "GET", path: "/panels/:threadId" } },
  }),
  /**
   * A panel's page, in the shape a plugin's page is handed over in (`installed.frame`), so the
   * app shows it in the same frame: no network, and no host to take media from.
   */
  page: op({
    scope: "thread",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      panelId: Type.String({ pattern: PANEL_ID }),
    }),
    output: Type.Object({
      html: Type.String(),
      media: Type.Array(Type.String()),
      title: Type.String(),
      updatedAt: Type.Number(),
      contentSecurityPolicy: Type.String(),
    }),
    description: "A panel's page, to show in a frame that can reach nothing",
    doors: { http: { method: "GET", path: "/panels/:threadId/:panelId/page" } },
  }),
  /** Take a panel away, for everyone. The agent can open it again. */
  close: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({
      threadId: Type.String(),
      panelId: Type.String({ pattern: PANEL_ID }),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Close a page pinned beside a thread",
    doors: { http: { method: "DELETE", path: "/panels/:threadId/:panelId" } },
  }),
  /**
   * Keep a panel past its thread: it becomes a plugin of one page, with no code, installed for
   * the person who asked. It is their own click, so nobody else is asked.
   */
  keep: op({
    scope: "thread",
    kind: "write",
    // It changes nothing of the thread's: whoever can see the panel can keep it.
    thread: "read",
    person: true,
    input: Type.Object({
      threadId: Type.String(),
      panelId: Type.String({ pattern: PANEL_ID }),
      scope: Type.Literal("me"),
    }),
    output: Type.Object({ pluginId: Type.String(), hash: Type.String() }),
    description: "Keep a thread's panel as a plugin of your own, shown beside every thread",
    doors: { http: { method: "POST", path: "/panels/:threadId/:panelId/keep", status: 201 } },
  }),
  changed: event(Type.Object({ threadId: Type.String() })),
})
