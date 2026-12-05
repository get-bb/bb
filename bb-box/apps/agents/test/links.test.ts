/**
 * Links and pages, through a real platform (bb box's slice 3): what an agent makes in a thread (a
 * visual in its timeline, a panel pinned beside it), a picture of a message and a file it keeps,
 * each read by a link Agents signed for one member, on its open route, with no session. A link
 * is read as its member each time: when the thread is made private, or they are taken out of the
 * workspace, the same link is refused; so is one past its time, and one changed to name anything
 * else.
 */
import {
  fileAttachmentId,
  imageAttachmentId,
  type ThreadState,
} from "@bb-box/agents-protocol";
import { signPageLink } from "@bb-box/agents-server";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  Client,
  agentsApps,
  agentsSecret,
  echoEnv,
  requestId,
  settled,
} from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;
let beaId: string;

beforeAll(async () => {
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({ apps: agentsApps(), env: echoEnv }));
  await platform.waitFor(/\[agents\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
  ({ id: beaId } = (await bea.ok("users.current", {})) as { id: string });
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

/** A picture of one pixel. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64",
);
const PAGES = "/open/agents/pages/";

/** What a link answers, asked with no session: only the link itself is sent. */
const read = (url: string) =>
  fetch(new URL(url, platform.url), { redirect: "manual" });
/** A link's status and words, for a refusal. */
const answer = async (url: string) => {
  const response = await read(url);
  return `${response.status} ${await response.text()}`;
};
const NOTHING = "404 There is nothing here.";

type Link = { url: string; expiresAt: number };
const link = async (
  client: Client,
  input: { kind: string; threadId?: string; id: string },
) => (await client.ok("pages.link", input)) as Link;

/** Something said to a thread, once the agent has answered it. */
async function said(
  threadId: string,
  text: string,
  more: Record<string, unknown> = {},
) {
  const view = await ada.follow(threadId);
  const before = view.state?.messages.length ?? 0;
  await ada.ok("threads.send", {
    threadId,
    text,
    requestId: requestId(),
    ...more,
  });
  return view.until(
    (state: ThreadState) =>
      settled(state) && state.messages.length > before + 1,
  );
}

/** A thread of Ada's, shared, with a first reply. */
async function sharedThread(): Promise<string> {
  const thread = (await ada.ok("threads.create", {
    text: "first words",
    requestId: requestId(),
  })) as { id: string };
  await (await ada.follow(thread.id)).until(settled);
  return thread.id;
}

const visualTool = (title: string, body: string) =>
  `/tool visual ${JSON.stringify({ title, html: `<!doctype html><title>${title}</title><p>${body}</p>` })}`;

describe("links and pages", () => {
  test("what an agent makes in a shared thread, a picture and a file of a message are read by both members by their links, with no session", async () => {
    const threadId = await sharedThread();

    // A visual in the timeline.
    await said(threadId, visualTool("Signups by week", "hello visual"));
    const { visuals } = (await bea.ok("visuals.list", { threadId })) as {
      visuals: { id: string; title: string }[];
    };
    expect(visuals.map((one) => one.title)).toEqual(["Signups by week"]);
    const visual = await link(bea, {
      kind: "visual",
      threadId,
      id: visuals[0]!.id,
    });
    expect(new URL(visual.url).pathname.startsWith(`${PAGES}visual/`)).toBe(
      true,
    );
    const page = await read(visual.url);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("hello visual");
    const policies = page.headers.get("content-security-policy")!;
    // Agents' own policy (no request leaves the page) and the platform's sandbox, both.
    expect(policies).toContain("default-src 'none'");
    expect(policies).toContain("sandbox allow-scripts allow-forms");
    expect(
      (
        (await bea.ok("visuals.get", { threadId, id: visuals[0]!.id })) as {
          html: string;
        }
      ).html,
    ).toContain("hello visual");

    // A panel pinned beside the thread, the same for everyone in it.
    await said(
      threadId,
      `/tool panel ${JSON.stringify({ action: "open", id: "notes", title: "Notes", html: "<!doctype html><p>pinned</p>" })}`,
    );
    for (const reader of [ada, bea]) {
      const { panels } = (await reader.ok("pages.panels", { threadId })) as {
        panels: { id: string; title: string; url: string }[];
      };
      expect(panels.map(({ id, title }) => ({ id, title }))).toEqual([
        { id: "notes", title: "Notes" },
      ]);
      const pinned = await read(panels[0]!.url);
      expect(pinned.status).toBe(200);
      expect(pinned.headers.get("cache-control")).toBe("no-store");
      expect(await pinned.text()).toContain("pinned");
    }
    expect(
      (
        (await bea.ok("panels.page", { threadId, panelId: "notes" })) as {
          html: string;
        }
      ).html,
    ).toContain("pinned");
    expect(await bea.ok("panels.list", { threadId })).toMatchObject({
      panels: [{ id: "notes" }],
    });
    // Closed by its creator, for everyone; a reader cannot.
    expect(
      (await bea.call("panels.close", { threadId, panelId: "notes" })).status,
    ).toBe(422);
    await ada.ok("panels.close", { threadId, panelId: "notes" });
    expect(await ada.ok("pages.panels", { threadId })).toEqual({ panels: [] });

    // A picture and a file of one message.
    const bytes = new TextEncoder().encode("a list of things to do\n");
    const place = (await ada.ok("uploads.place", {
      size: bytes.length,
      contentType: "text/plain",
    })) as { id: string; url: string };
    expect(
      (await fetch(place.url, { method: "POST", body: bytes })).status,
    ).toBe(204);
    const messageId = `m-${requestId()}`;
    await said(threadId, "look at these", {
      messageId,
      images: [{ mimeType: "image/png", data: PIXEL.toString("base64") }],
      files: [
        {
          id: place.id,
          name: "todo.txt",
          mimeType: "text/plain",
          size: bytes.length,
        },
      ],
    });
    for (const reader of [ada, bea]) {
      const picture = await read(
        (
          await link(reader, {
            kind: "image",
            threadId,
            id: imageAttachmentId(threadId, messageId, 0)!,
          })
        ).url,
      );
      expect(picture.status).toBe(200);
      expect(picture.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await picture.arrayBuffer())).toEqual(PIXEL);

      // A thread's file is linked by its upload's id (`fileOfAttachmentId` reads it from the
      // attachment's).
      expect(fileAttachmentId(threadId, place.id)).toBe(
        `${place.id}-${threadId}`,
      );
      const file = await read(
        (await link(reader, { kind: "file", threadId, id: place.id })).url,
      );
      expect(file.status).toBe(200);
      // Not shown in a page: a download.
      expect(file.headers.get("content-disposition")).toMatch(/^attachment/);
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    }
  });

  test("a link past its time, or changed to name anything else, is refused with the same words", async () => {
    const threadId = await sharedThread();
    const messageId = `m-${requestId()}`;
    await said(threadId, "a picture", {
      messageId,
      images: [{ mimeType: "image/png", data: PIXEL.toString("base64") }],
    });
    const id = imageAttachmentId(threadId, messageId, 0)!;
    const good = await link(bea, { kind: "image", threadId, id });
    expect((await read(good.url)).status).toBe(200);

    // Signed with the backend's own key, from its app's secret: one that ran out a moment ago,
    // and the same one still good, which is served.
    const secret = agentsSecret(platform.dataDir);
    const base = new URL(PAGES, platform.url).href;
    const signed = (expiresAt: number) =>
      signPageLink(
        secret.trim(),
        { kind: "image", threadId, id, userId: beaId, expiresAt },
        base,
      );
    expect(await answer(await signed(Date.now() - 1000))).toBe(NOTHING);
    expect((await read(await signed(Date.now() + 60_000))).status).toBe(200);

    // The same signature over another thing: another picture, another kind, another thread,
    // another person.
    const url = new URL(good.url);
    const changed = (
      change: (path: string[], query: URLSearchParams) => void,
    ) => {
      const next = new URL(url);
      const path = next.pathname.split("/");
      change(path, next.searchParams);
      next.pathname = path.join("/");
      return next.href;
    };
    const other = await sharedThread();
    for (const forged of [
      changed(
        (path) =>
          (path[path.length - 1] = imageAttachmentId(threadId, messageId, 1)!),
      ),
      changed((path) => (path[path.length - 3] = "file")),
      changed((path) => (path[path.length - 2] = other)),
      changed((_path, query) => query.set("u", "someone-else")),
      changed((_path, query) =>
        query.set("e", String(Number(query.get("e")) + 1)),
      ),
    ]) {
      expect(await answer(forged)).toBe(NOTHING);
    }
  });

  test("a member who loses a thread, and then the workspace, is refused by the same link", async () => {
    // A shared thread made private.
    const thread = await sharedThread();
    await said(thread, visualTool("Plan", "for now everyone's"));
    const { visuals } = (await bea.ok("visuals.list", {
      threadId: thread,
    })) as {
      visuals: { id: string }[];
    };
    const inPrivate = await link(bea, {
      kind: "visual",
      threadId: thread,
      id: visuals[0]!.id,
    });
    expect((await read(inPrivate.url)).status).toBe(200);
    await ada.ok("threads.update", { threadId: thread, private: true });
    expect(await answer(inPrivate.url)).toBe(NOTHING);
    // Ada's own link to it still opens.
    const hers = await link(ada, {
      kind: "visual",
      threadId: thread,
      id: visuals[0]!.id,
    });
    expect((await read(hers.url)).status).toBe(200);

    // Out of the workspace: a shared thread's visual and an upload of her own.
    const shared = await sharedThread();
    await said(shared, visualTool("For everyone", "shared page"));
    const listed = (await bea.ok("visuals.list", { threadId: shared })) as {
      visuals: { id: string }[];
    };
    const inShared = await link(bea, {
      kind: "visual",
      threadId: shared,
      id: listed.visuals[0]!.id,
    });
    const bytes = new TextEncoder().encode("hers");
    const place = (await bea.ok("uploads.place", { size: bytes.length })) as {
      id: string;
      url: string;
    };
    expect(
      (await fetch(place.url, { method: "POST", body: bytes })).status,
    ).toBe(204);
    const upload = await link(bea, { kind: "upload", id: place.id });
    expect((await read(inShared.url)).status).toBe(200);
    expect((await read(upload.url)).status).toBe(200);

    const member = (await people.bea.call("GET", "/shell/me")).body.me
      .id as string;
    expect(
      (await people.ada.call("DELETE", `/shell/members/${member}`)).status,
    ).toBe(200);
    // Agents is told of the removal by the platform: in a moment, every link of hers is refused.
    await waitUntil(
      async () => (await answer(inShared.url)) === NOTHING,
      30_000,
    );
    expect(await answer(upload.url)).toBe(NOTHING);
    // The thread is still there for those who are members.
    const again = await link(ada, {
      kind: "visual",
      threadId: shared,
      id: listed.visuals[0]!.id,
    });
    expect((await read(again.url)).status).toBe(200);
  });
});
