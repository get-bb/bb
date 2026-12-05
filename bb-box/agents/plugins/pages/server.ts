import {
  definePlugin,
  doc,
  fail,
  type ServerApi,
  threadHost,
} from "@bb-box/agents-plugin";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import type { ThreadPanel } from "@bb-box/agents-protocol";
import {
  MAX_PAGE_BYTES,
  MAX_PAGE_TITLE,
  MAX_PANELS,
  MAX_VISUALS,
  PAGE_CONTENT_POLICY,
  PANEL_ID,
  panels,
  VISUAL_DEFAULT_HEIGHT,
  VISUAL_MAX_HEIGHT,
  VISUAL_MIN_HEIGHT,
  type VisualSummary,
  visuals,
} from "./contract.ts";
import {
  PAGE_STYLE,
  PAGE_STYLE_SECTION,
  PANEL_GUIDE,
  VISUAL_GUIDE,
} from "./guide.ts";

/** The thread's visuals without their pages, in the order they were drawn. */
const VisualsDoc = doc<{ items: VisualSummary[] }>("pages.visuals", () => ({
  items: [],
}));
/** The thread's panels without their pages, in the order they were opened. */
const PanelsDoc = doc<{ panels: ThreadPanel[] }>("pages.panels", () => ({
  panels: [],
}));
/** One page. Each is a document of its own, so a list never carries half a megabyte. */
const visualDoc = (id: string) =>
  doc<{ html: string }>(`pages.visual.${id}`, () => ({ html: "" }));
const panelDoc = (id: string) =>
  doc<{ html: string }>(`pages.panel.${id}`, () => ({ html: "" }));

const VISUAL_ID = /^vis_[a-z0-9]{12}$/;
const PANEL = new RegExp(PANEL_ID);

function visualId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let text = "";
  for (const byte of bytes) text += (byte % 36).toString(36);
  return `vis_${text}`;
}

const bytesOf = (text: string) => new TextEncoder().encode(text).length;
const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
const titled = (title: string) =>
  title.replace(/\s+/g, " ").trim().slice(0, MAX_PAGE_TITLE);

/** Why a page cannot be kept, in words for the model, or null for one that can. */
export function pageProblem(
  html: string,
  what: "visual" | "panel",
): string | null {
  if (html.trim() === "") return `A ${what} needs a page: \`html\` was empty.`;
  const bytes = bytesOf(html);
  if (bytes > MAX_PAGE_BYTES) {
    return `That page is ${kb(bytes)}; a ${what} can be up to ${kb(MAX_PAGE_BYTES)}. Draw less data, or leave out what the page does not need.`;
  }
  return null;
}

/**
 * Pages: UI the agent adds with nothing installed. `visual` draws a page in the timeline, where
 * the call happened; `panel` pins one beside the thread and keeps it current. Both are kept in
 * the thread's own documents, so they are there after a reload and the same for everyone in the
 * thread, and both are shown in a frame that can reach nothing.
 */
export const pagesPlugin = definePlugin({
  manifest: {
    id: "pages",
    name: "Pages",
    description:
      "Pages the agent writes: a visual in the timeline, a panel beside the thread.",
    core: true,
  },
  contracts: [visuals, panels],
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const threadId = thread.id;
    const drawn = thread.doc(VisualsDoc);
    const pinned = thread.doc(PanelsDoc);

    bb.add(threadHost.panels, {
      list: async () => [...(await pinned.get()).panels],
      watch: async (listener) => (await pinned.watch?.(listener)) ?? (() => {}),
    });

    bb.implement(visuals.list, async () => ({
      visuals: [...(await drawn.get()).items],
    }));

    bb.implement(visuals.get, async ({ id }) => {
      const visual = VISUAL_ID.test(id)
        ? (await drawn.get()).items.find((item) => item.id === id)
        : undefined;
      if (visual === undefined)
        return fail("not_found", "There is no such page in this thread");
      const { html } = await thread.doc(visualDoc(id)).get();
      return {
        id,
        title: visual.title,
        height: visual.height,
        html,
        contentSecurityPolicy: PAGE_CONTENT_POLICY,
      };
    });

    bb.implement(panels.list, async () => ({
      panels: [...(await pinned.get()).panels],
    }));

    bb.implement(panels.page, async ({ panelId }) => {
      const panel = (await pinned.get()).panels.find(
        (one) => one.id === panelId,
      );
      if (panel === undefined)
        return fail("not_found", "There is no such panel beside this thread");
      const { html } = await thread.doc(panelDoc(panelId)).get();
      return {
        html,
        media: [],
        title: panel.title,
        updatedAt: panel.updatedAt,
        contentSecurityPolicy: PAGE_CONTENT_POLICY,
      };
    });

    /** Take a panel off the thread. False where there was none. */
    const close = async (panelId: string): Promise<boolean> => {
      const closed = await pinned.update((state) => {
        const before = state.panels.length;
        state.panels = state.panels.filter((panel) => panel.id !== panelId);
        return state.panels.length < before;
      });
      if (!closed) return false;
      // The page goes with it: a panel opened again under the same id starts from nothing.
      await thread.doc(panelDoc(panelId)).update((page) => {
        page.html = "";
      });
      bb.emit(panels.changed, { threadId });
      return true;
    };

    bb.implement(panels.close, async ({ panelId }) => {
      if (!(await close(panelId)))
        fail("not_found", "There is no such panel beside this thread");
      return { ok: true as const };
    });

    const text = (value: string) => ({
      output: [{ type: "text" as const, text: value }],
    });
    const refuse = (value: string) => ({ ...text(value), isError: true });

    bb.agent.extend({
      sections: [
        section("pages", async () => {
          const open = (await pinned.get().catch(() => ({ panels: [] })))
            .panels;
          return [
            "When a chart, a table of figures, a diagram, a timeline or a mock-up would say more than prose, draw it with the `visual` tool: you write a small HTML page and the people in the thread see it in the conversation itself, where you called it. Use it for answers that have a shape, and not for a few sentences or a short list. They see the page as part of your answer, so do not announce it or restate what is in it.",
            "For something worth keeping in view while the work goes on (a checklist, a table that fills in, the state of a long job), pin a page beside the thread with the `panel` tool and update it as things change. Everyone in the thread sees the same panels, and a person can close one or keep it for themselves.",
            open.length === 0
              ? "No panel is open."
              : `Panels open now:\n${open.map((panel) => `- ${panel.id}: ${panel.title}`).join("\n")}`,
          ].join("\n");
        }),
        // Said once for both kinds of page, and only once one of them has been loaded.
        section(PAGE_STYLE_SECTION, ({ agent }) =>
          agent.tools.some(
            (tool) => tool.name === "visual" || tool.name === "panel",
          )
            ? PAGE_STYLE
            : undefined,
        ),
      ],
      tools: [
        defineTool({
          name: "visual",
          // Described to the model only once it loads it (`load_tools`).
          deferred: true,
          description: `Show the people in this thread a page you wrote, drawn in the conversation where you call it. Give one complete, self-contained HTML document with its styles and scripts inline, and call it before you write your reply, which should add only what the page does not say. ${VISUAL_GUIDE}`,
          parameters: Type.Object({
            title: Type.String({
              description: "A short name for the page: “Signups by week, Q3”",
            }),
            html: Type.String({ description: "The complete HTML document" }),
            height: Type.Optional(
              Type.Number({
                description: `About how tall the page is, in pixels, at 728px wide. The frame fits the page up to this and scrolls past it. ${VISUAL_DEFAULT_HEIGHT} where left out.`,
              }),
            ),
          }),
          execute: async (args) => {
            const title = titled(args.title);
            if (title === "") return refuse("A visual needs a title.");
            const problem = pageProblem(args.html, "visual");
            if (problem !== null) return refuse(problem);
            const asked = Number.isFinite(args.height)
              ? args.height!
              : VISUAL_DEFAULT_HEIGHT;
            const visual: VisualSummary = {
              id: visualId(),
              title,
              height: Math.min(
                VISUAL_MAX_HEIGHT,
                Math.max(VISUAL_MIN_HEIGHT, Math.round(asked)),
              ),
              bytes: bytesOf(args.html),
              createdAt: bb.now(),
            };
            // The page first, so that a visual on the list always has one.
            await thread.doc(visualDoc(visual.id)).update((page) => {
              page.html = args.html;
            });
            const kept = await drawn.update((state) => {
              if (state.items.some((item) => item.id === visual.id))
                return true;
              if (state.items.length >= MAX_VISUALS) return false;
              state.items.push(visual);
              return true;
            });
            if (!kept) {
              await thread.doc(visualDoc(visual.id)).update((page) => {
                page.html = "";
              });
              return refuse(
                `This thread already has ${MAX_VISUALS} visuals, which is as many as one keeps. Say it in your reply, or pin a panel and update it.`,
              );
            }
            return {
              ...text(
                "Shown to the people in this thread, in the conversation where you called this. Do not describe the page; reply with only what it does not already say.",
              ),
              details: {
                visual: {
                  id: visual.id,
                  title: visual.title,
                  height: visual.height,
                },
              },
            };
          },
        }),
        defineTool({
          name: "panel",
          // Described to the model only once it loads it (`load_tools`).
          deferred: true,
          description: `Pin a page you wrote beside this thread, for everyone in it: \`open\` one under an id of your choosing with a title and a complete, self-contained HTML document; \`update\` it by the same id with a new page, a new title or both, as often as the work changes; \`close\` it when it has nothing more to say. A thread has at most ${MAX_PANELS} panels, each up to ${kb(MAX_PAGE_BYTES)}. ${PANEL_GUIDE}`,
          parameters: Type.Object({
            action: Type.Union([
              Type.Literal("open"),
              Type.Literal("update"),
              Type.Literal("close"),
            ]),
            id: Type.String({
              description:
                "Your name for the panel, which you update and close it by: lower-case letters, digits and hyphens, such as “release-checklist”.",
            }),
            title: Type.Optional(
              Type.String({
                description:
                  "For open, and to rename on update: the tab's name.",
              }),
            ),
            html: Type.Optional(
              Type.String({
                description:
                  "For open, and to redraw on update: the complete HTML document.",
              }),
            ),
          }),
          execute: async (args, api) => {
            const full = `A thread has at most ${MAX_PANELS} panels. Close one you are done with, or put this into one that is open.`;
            if (!PANEL.test(args.id)) {
              return refuse(
                "A panel's id is lower-case letters, digits and hyphens, starts with a letter and is at most 40 characters.",
              );
            }
            if (args.action === "close") {
              return (await close(args.id))
                ? text(`Closed the panel "${args.id}".`)
                : refuse(`There is no panel "${args.id}" beside this thread.`);
            }
            const title =
              args.title === undefined ? undefined : titled(args.title);
            if (title === "") return refuse("A panel's title cannot be empty.");
            if (args.html !== undefined) {
              const problem = pageProblem(args.html, "panel");
              if (problem !== null) return refuse(problem);
            }
            const existing = (await pinned.get()).panels.find(
              (panel) => panel.id === args.id,
            );
            if (args.action === "update" && existing === undefined) {
              return refuse(
                `There is no panel "${args.id}" beside this thread. Open it first.`,
              );
            }
            if (
              existing === undefined &&
              (title === undefined || args.html === undefined)
            ) {
              return refuse(
                "Opening a panel needs a title and a page: give `title` and `html`.",
              );
            }
            if (
              existing !== undefined &&
              title === undefined &&
              args.html === undefined
            ) {
              return refuse("Nothing to change: give `html`, `title` or both.");
            }
            if (
              existing === undefined &&
              (await pinned.get()).panels.length >= MAX_PANELS
            ) {
              return refuse(full);
            }
            // The page before the list: whoever hears that the list changed finds the new page.
            const page = thread.doc(panelDoc(args.id));
            if (args.html !== undefined) {
              const html = args.html;
              await page.update((kept) => {
                kept.html = html;
              });
            }
            const now = bb.now();
            const by = { type: "agent" as const, toolCallId: api.callId };
            const written = await pinned.update((state) => {
              const panel = state.panels.find((one) => one.id === args.id);
              if (panel !== undefined) {
                if (title !== undefined) panel.title = title;
                if (args.html !== undefined) panel.bytes = bytesOf(args.html);
                panel.updatedAt = now;
                panel.by = by;
                return true;
              }
              if (title === undefined || args.html === undefined) return false;
              if (state.panels.length >= MAX_PANELS) return false;
              state.panels.push({
                id: args.id,
                title,
                bytes: bytesOf(args.html),
                openedAt: now,
                updatedAt: now,
                by,
              });
              return true;
            });
            if (!written) {
              // Another call took the last place, or closed this one, in between.
              await page.update((kept) => {
                kept.html = "";
              });
              return refuse(full);
            }
            bb.emit(panels.changed, { threadId });
            return text(
              existing === undefined
                ? `Pinned "${title}" beside the thread as the panel "${args.id}". Everyone in the thread sees it; update it by that id.`
                : `Updated the panel "${args.id}". Everyone who has it open sees the new page.`,
            );
          },
        }),
      ],
    });
  },
});
