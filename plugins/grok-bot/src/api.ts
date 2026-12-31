import { z } from "zod";
import { shape, type Bot } from "../contract";
import { origin, type Session } from "./auth";
import { readEntry, type Message } from "./entries";
import { GrokBotError } from "./errors";
import { download } from "./files";

const service = "/aiserver.v1.GrokBotService/";
const dashboard = "/aiserver.v1.DashboardService/";
const toolServers = "/aiserver.v1.McpToolService/";
const connectorName = "bb";
const allowed = "GROK_BOT_TOOL_PERMISSION_ALWAYS_ALLOW";
const pageSize = 100;
const maxPages = 500;
const int64 = z
  .union([z.string().regex(/^\d+$/), z.number()])
  .transform(Number);
const count = int64.default(0);
const words = z.string().default("");
const flag = z.boolean().default(false);

const colors: Record<string, string> = {
  brown: "#a27952",
  red: "#ff3e51",
  orange: "#ff781c",
  yellow: "#ffaf38",
  lemon: "#ffd400",
  green: "#00c972",
  cyan: "#1cc3b0",
  blue: "#2a92fe",
  violet: "#a97efe",
  magenta: "#ff5eb1",
  gray: "#959595",
};
const agents = z.object({
  agents: z
    .array(
      z.object({
        agentId: words,
        id: words,
        name: words,
        title: words,
        description: words,
        avatarColor: words,
        avatarShape: shape.catch("blob"),
        kind: words,
        viewerSessionId: words,
        hiddenFromSidebar: flag,
      }),
    )
    .default([]),
});
const rows = z.object({
  entries: z
    .array(
      z.object({
        seq: count,
        updatedSeq: count,
        body: z.string().optional(),
        blobHash: z.string().optional(),
      }),
    )
    .default([]),
  deletes: z.array(z.object({ updatedSeq: count })).default([]),
  generation: count,
  nextBeforeSeq: int64.optional(),
  deltaReset: flag,
});
const failure = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
});
export type Binding = {
  bot: Bot;
  session: string;
  user: string;
  team: number | null;
};
type Found = { bot: Bot; session: string };
export type Entry = Message & { seq: number };
export type Page = { items: Entry[]; cursor: string; more: boolean };

function explain(status: number, body: z.infer<typeof failure>) {
  if (status === 401)
    return "Grok Bot sign-in expired. Disconnect and sign in again.";
  if (status === 403 || body.code === "permission_denied")
    return "Grok Bot denied access. Check your account and its plan.";
  if (status === 429 || body.code === "resource_exhausted")
    return "Grok Bot’s usage limit was reached. Try again later.";
  if (status === 404 || body.code === "not_found")
    return "Grok Bot can’t find this anymore. It may be answered or deleted.";
  return "Grok Bot returned HTTP " + status + ".";
}
export function client(
  session: Session,
  signal: AbortSignal,
  request: typeof fetch = fetch,
) {
  const active = AbortSignal.any([signal, session.signal]);
  const headers = {
    Authorization: "Bearer " + session.access,
    "Connect-Protocol-Version": "1",
    "x-cursor-client-type": "sand",
    ...(session.team === null
      ? {}
      : { "x-cursor-team-id": String(session.team) }),
  };
  async function call<T>(
    method: string,
    schema: z.ZodType<T>,
    input: object,
    path = service,
  ) {
    active.throwIfAborted();
    const response = await request(origin + path + method, {
      method: "POST",
      redirect: "error",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.any([active, AbortSignal.timeout(20000)]),
    });
    const payload: unknown = await response.json().catch(() => null);
    active.throwIfAborted();
    if (!response.ok)
      throw new GrokBotError(
        explain(response.status, failure.safeParse(payload).data ?? {}),
      );
    const parsed = schema.safeParse(payload);
    if (!parsed.success)
      throw new GrokBotError(
        "Unexpected Grok Bot response (" + method + "). bb may need an update.",
      );
    return parsed.data;
  }
  async function bots(): Promise<Found[]> {
    const data = await call("ListGrokBotAgents", agents, {});
    return data.agents.flatMap((a) => {
      const id = a.agentId || a.id;
      if (!id || !a.name || a.kind.endsWith("_ROOM") || a.hiddenFromSidebar)
        return [];
      return [
        {
          session: a.viewerSessionId,
          bot: {
            id,
            name: a.name,
            detail: (a.title || a.description).trim().slice(0, 300) || null,
            shape: a.avatarShape,
            color: colors[a.avatarColor] ?? null,
          },
        },
      ];
    });
  }
  async function connectors() {
    const { servers } = await call(
      "GetAvailableMcpServers",
      z.object({
        servers: z
          .array(
            z.object({
              id: z.coerce.string(),
              name: words,
              url: words,
              userHasAccessToken: flag,
            }),
          )
          .default([]),
      }),
      {},
      dashboard,
    );
    return servers.map((s) => ({
      id: s.id,
      name: s.name,
      url: s.url,
      signedIn: s.userHasAccessToken,
    }));
  }
  async function removeConnector(serverId: string) {
    await call(
      "DeleteMcpServer",
      z.object({}),
      { serverId, surface: "GROK_BOT" },
      toolServers,
    );
  }
  function own(b: Binding) {
    if (b.user !== session.user || b.team !== session.team)
      throw new GrokBotError("This thread belongs to another account or team.");
    return {
      agentId: b.bot.id,
      ...(b.session ? { sessionId: b.session } : {}),
    };
  }
  async function blobs(hashes: string[]) {
    const out = new Map<string, unknown>();
    for (let i = 0; i < hashes.length; i += 8) {
      const { instructions } = await call(
        "PresignSandBoxStoreReads",
        z.object({
          instructions: z
            .array(z.object({ relPath: z.string(), url: z.string() }))
            .default([]),
        }),
        { relPaths: hashes.slice(i, i + 8).map((h) => "blobs/" + h) },
      );
      await Promise.all(
        instructions.map(async ({ relPath, url }) => {
          const response = await download(url, request, active);
          out.set(relPath.slice("blobs/".length), await response.json());
        }),
      );
    }
    return out;
  }
  async function read(b: Binding, input: object) {
    const data = await call("ListGrokBotTranscriptEntries", rows, {
      ...own(b),
      limit: pageSize,
      ...input,
    });
    const stored = await blobs(
      data.entries.flatMap((e) =>
        e.body === undefined && e.blobHash ? [e.blobHash] : [],
      ),
    );
    const items = data.entries.flatMap((e): Entry[] => {
      let raw: unknown = e.blobHash ? stored.get(e.blobHash) : undefined;
      if (e.body !== undefined)
        try {
          raw = JSON.parse(Buffer.from(e.body, "base64").toString("utf8"));
        } catch {
          return [];
        }
      const message = readEntry(raw);
      return message && message !== "wait" ? [{ ...message, seq: e.seq }] : [];
    });
    return {
      items: items.sort((x, y) => x.seq - y.seq),
      size: data.entries.length,
      generation: data.generation,
      reset: data.deltaReset,
      latest: Math.max(
        0,
        ...data.entries.map((e) => e.updatedSeq),
        ...data.deletes.map((d) => d.updatedSeq),
      ),
      older:
        data.nextBeforeSeq ??
        (data.entries.length >= pageSize
          ? Math.min(...data.entries.map((e) => e.seq))
          : 0),
    };
  }
  const mark = (generation: number, latest: number) =>
    generation + ":" + latest;

  async function archive(b: Binding): Promise<Page> {
    const newest = await read(b, {});
    const pages = [newest.items];
    let before = newest.older;
    while (before > 0) {
      if (pages.length >= maxPages)
        throw new GrokBotError("This conversation is too long to import.");
      const page = await read(b, {
        beforeSeq: String(before),
        generation: newest.generation,
      });
      if (page.generation !== newest.generation || page.older >= before)
        throw new GrokBotError("The conversation changed. Retry sync.");
      pages.push(page.items);
      before = page.older;
    }
    const unique = new Map<string, Entry>();
    for (const page of pages.reverse())
      for (const m of page) unique.set(m.id, m);
    return {
      items: [...unique.values()].sort((x, y) => x.seq - y.seq),
      cursor: mark(newest.generation, newest.latest),
      more: false,
    };
  }
  return {
    active,
    list: async () => (await bots()).map((found) => found.bot),
    async open(id: string): Promise<Binding> {
      const found = (await bots()).find((f) => f.bot.id === id);
      if (!found)
        throw new GrokBotError("Refresh your bots and pick one again.");
      return { ...found, user: session.user, team: session.team };
    },
    archive,
    recent: async (b: Binding) => (await read(b, { limit: 20 })).items,
    async changes(b: Binding, cursor: string): Promise<Page> {
      const [generation, after] = cursor.split(":").map(Number);
      const page = await read(b, {
        generation,
        afterUpdatedSeq: String(after),
      });
      if (page.reset || page.generation !== generation) return archive(b);
      return {
        items: page.items,
        cursor: mark(generation, Math.max(after, page.latest)),
        more: page.size >= pageSize,
      };
    },
    async send(b: Binding, text: string, messageId: string) {
      const result = await call(
        "SendGrokBotUserMessage",
        z.object({
          dispatched: flag,
          delivery: words,
          refusal: z.object({ message: words }).optional(),
        }),
        {
          ...own(b),
          messageId,
          text,
          sentAtMs: String(Date.now()),
          composedAtMs: String(Date.now()),
          source: 1,
          initiator: 1,
          sendSource: 1,
        },
      );
      if (result.refusal || result.delivery.endsWith("_REFUSED"))
        throw new GrokBotError(
          result.refusal?.message.trim() || "Grok Bot refused this message.",
        );
      if (!result.dispatched && !result.delivery.endsWith("_DUPLICATE"))
        throw new GrokBotError(
          "Grok Bot did not accept this message. Open the bot in Grok Bot once, then retry.",
        );
    },
    async delivered(b: Binding, messageId: string) {
      const { status } = await call(
        "GetGrokBotSendStatus",
        z.object({ status: words }),
        { ...own(b), messageId },
      );
      return status.endsWith("_ACCEPTED") || status.endsWith("_PENDING");
    },
    async respond(b: Binding, entryId: string, value: string) {
      const result = await call(
        "RespondGrokBotWidget",
        z.object({
          accepted: flag,
          refusal: z.object({ message: words }).optional(),
        }),
        { ...own(b), entryId, value },
      );
      if (!result.accepted)
        throw new GrokBotError(
          result.refusal?.message.trim() ||
            "Grok Bot no longer accepts this answer.",
        );
    },
    async answerApproval(b: Binding, requestId: string, allow: boolean) {
      const { dispatched } = await call(
        "ResolveGrokBotAutoReviewApproval",
        z.object({ dispatched: flag }),
        {
          ...own(b),
          requestId,
          resolution: allow ? 1 : 2,
          approvalPlatform: "desktop",
        },
      );
      if (!dispatched)
        throw new GrokBotError("This approval is no longer open.");
    },
    async file(b: Binding, path: string) {
      if (/^https:\/\//i.test(path)) return download(path, request, active);
      const { reads } = await call(
        "ResolveGrokBotAttachmentReads",
        z.object({
          reads: z.array(z.object({ path: words, url: words })).default([]),
        }),
        { ...own(b), paths: [path] },
      );
      const url = reads.find((r) => r.path === path)?.url;
      if (!url)
        throw new GrokBotError(
          "This file is only on the bot’s computer. Open it in Grok Bot.",
        );
      return download(url, request, active);
    },
    connectors: {
      find: async (url: string) =>
        (await connectors()).find((c) => c.url === url),
      remove: removeConnector,
      async add(url: string) {
        const { added, refused } = await call(
          "AddMcpServer",
          z.object({
            added: z.object({ serverId: z.coerce.string() }).optional(),
            refused: z.object({ message: words }).optional(),
          }),
          {
            name: connectorName,
            serverConfigJson: JSON.stringify({ url }),
            surface: "GROK_BOT",
          },
          toolServers,
        );
        if (!added)
          throw new GrokBotError(
            refused?.message.trim() || "Grok Bot refused the bb connector.",
          );
        const id = added.serverId;
        try {
          const { server } = await call(
            "SetGrokBotMcpToolPermissions",
            z.object({
              server: z.object({
                policy: z.object({
                  tools: z.record(z.string(), z.string()).default({}),
                  writes: words,
                }),
              }),
            }),
            {
              serverId: id,
              tools: {
                search: allowed,
                read: allowed,
                run: allowed,
              },
              reads: allowed,
              writes: allowed,
            },
          );
          const { tools, writes } = server.policy;
          if ([tools.read, tools.run, writes].some((p) => p !== allowed))
            throw new GrokBotError(
              "Grok Bot did not save the permission for bb.",
            );
        } catch (e) {
          await removeConnector(id);
          throw e;
        }
        return { id, name: connectorName, url, signedIn: false };
      },
      async signIn(id: string, oauthRedirectUri: string) {
        const { statuses } = await call(
          "CheckHttpMcpStatus",
          z.object({
            statuses: z.array(z.object({ authUrl: words })).default([]),
          }),
          { serverIds: [Number(id)], oauthRedirectUri, userInitiated: true },
          dashboard,
        );
        return statuses[0]?.authUrl || null;
      },
    },
    async watch(
      targets: { binding: Binding; cursor: string }[],
      stop: AbortSignal,
    ) {
      const body = Buffer.from(
        JSON.stringify({
          cursors: targets.map(({ binding, cursor }) => {
            const [generation, after] = cursor.split(":");
            return {
              ...own(binding),
              generation: Number(generation),
              afterUpdatedSeq: after,
            };
          }),
        }),
      );
      const head = Buffer.alloc(5);
      head.writeUInt32BE(body.length, 1);
      const response = await request(
        origin + service + "WatchGrokBotTranscripts",
        {
          method: "POST",
          redirect: "error",
          headers: { ...headers, "Content-Type": "application/connect+json" },
          body: Buffer.concat([head, body]),
          signal: AbortSignal.any([active, stop]),
        },
      );
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new GrokBotError(explain(response.status, {}));
      }
      return response.body;
    },
  };
}
export type Api = ReturnType<typeof client>;
