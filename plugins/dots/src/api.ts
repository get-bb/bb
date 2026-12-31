import { readPost, postText } from "./posts";
import {
  audioSdp,
  emoji,
  fileId,
  picker,
  type Choice,
  type Attachments,
} from "../contract";
import { download, fileDetails, location } from "./files";
import { connector } from "./connector";
import { encodeAppearance } from "./appearance";
import { z } from "zod";
import type { Session } from "./auth";
import type { CallSummary, Dot } from "../contract";

const key = z.string().regex(/^[a-zA-Z0-9_~-]{1,200}$/);
export const roomId = z.union([z.string().regex(/^[a-f0-9]{32}$/i), z.guid()]);
const tasks = z.object({
  items: z.array(
    z.object({
      id: key,
      display_title: z.string().nullish(),
      title: z.string().nullish(),
      is_enabled: z.boolean(),
      display_schedule: z.string().nullish(),
      timing_mode: z.string().nullish(),
      executor: z.string().nullish(),
      next_run_times: z.array(z.unknown()),
    }),
  ),
});
const entry = z.object({
  permissions: z.array(z.string()).nullish(),
  created_by_me: z.boolean().nullish(),
  service_account_account_user_id: z.string().nullish(),
  active_root_thread_id: z.string().nullish(),
  id: key,
  display_name: z.string().min(1),
  avatar_manifest: z.unknown().optional(),
  scope: z.string().nullish(),
  messaging_room_id: z.string().nullish(),
  is_primary: z.boolean().nullish(),
  is_paused: z.boolean().nullish(),
  status: z.string().nullish(),
});
const catalog = z.object({
  items: z.array(entry),
  cursor: z.string().nullish(),
});
const meta = z.object({
  structure: z.string().optional(),
  is_deactivated: z.boolean().optional(),
  is_fedramp_compliant_workspace: z.boolean().optional(),
  workspace_backend_origin: z.string().nullish(),
});
const inventory = z.object({
  account_ordering: z.array(z.string()).optional(),
  accounts: z.union([
    z.array(
      meta.extend({ id: key, can_access_with_session: z.boolean().nullish() }),
    ),
    z.record(
      z.string(),
      z.object({
        account: meta.extend({ account_id: key }),
        can_access_with_session: z.boolean().nullish(),
      }),
    ),
  ]),
});
const room = z.object({
  id: roomId,
  aeon_id: key,
  membership_status: z.literal("active"),
  members: z.array(
    z.object({ account_user_id: z.string(), aeon_id: z.string().nullish() }),
  ),
});
const callAttachment = z.object({
  type: z.literal("call"),
  duration_ms: z.number().nullish().catch(null),
  outcome: z.string().nullish().catch(null),
});
function callDetails(value: unknown): CallSummary["calls"] {
  const parsed = callAttachment.safeParse(value);
  if (!parsed.success) return [];
  const { duration_ms, outcome } = parsed.data;
  const seconds = Math.floor(Math.max(0, duration_ms ?? 0) / 1000);
  return [
    {
      label:
        outcome === "failed"
          ? "Call failed"
          : outcome === "interrupted"
            ? "Call interrupted"
            : outcome === "not_connected"
              ? "Call didn’t connect"
              : "Call ended",
      duration:
        duration_ms == null
          ? null
          : Math.floor(seconds / 60) +
            ":" +
            String(seconds % 60).padStart(2, "0"),
    },
  ];
}
const message = z.object({
  message_metadata: z
    .object({ option_picker: picker.nullish().catch(null) })
    .nullish()
    .catch(null),
  generation: z.object({ status: z.string() }).nullish().catch(null),
  id: key,
  role: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  account_user_id: z.string().nullish(),
  deleted_at: z.string().nullish(),
  request_id: z.string().nullish(),
  reactions: z.record(z.string(), z.unknown()).nullish().catch(null),
  content: z
    .object({
      text: z.string().nullish(),
      attachments: z.array(z.unknown()).optional(),
    })
    .optional(),
});
const page = z.object({
  items: z.array(message),
  prev_cursor: z.string().nullish(),
  next_cursor: z.string().nullish(),
});
export type Binding = {
  dot: Dot;
  room: string;
  member: string;
  user: string;
  account: string;
};
export class DotsError extends Error {}
export const reason = (e: unknown) =>
  e instanceof DotsError
    ? e.message
    : "Could not reach Dots. Check your connection and sign-in.";
export function client(session: Session, signal: AbortSignal, request = fetch) {
  const { account, user } = session;
  const active = AbortSignal.any([signal, session.signal]);
  async function raw(path: string, post?: object | null) {
    active.throwIfAborted();
    const response = await request("https://chatgpt.com/backend-api/" + path, {
      method: post === undefined ? "GET" : "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + session.access,
        "ChatGPT-Account-Id": account,
        ...(post ? { "Content-Type": "application/json" } : {}),
      },
      body: post ? JSON.stringify(post) : undefined,
      signal: AbortSignal.any([active, AbortSignal.timeout(15000)]),
    });
    if (!response.ok) {
      if (path.includes("/voice/calls")) {
        if (response.status === 409)
          throw new DotsError("A call may already be active. End it first.");
        if ([401, 403, 404].includes(response.status))
          throw new DotsError(
            "ChatGPT did not allow voice calls for this Dot or sign-in.",
          );
        if (response.status === 429)
          throw new DotsError(
            "ChatGPT’s voice limit was reached. Try again later.",
          );
        throw new DotsError(
          "ChatGPT could not connect the call (HTTP " + response.status + ").",
        );
      }
      if (response.status === 401 || response.status === 403)
        throw new DotsError(
          "ChatGPT denied Dots access. Check your account and Dots availability.",
        );
      throw new DotsError("Dots returned HTTP " + response.status + ".");
    }
    return response;
  }
  async function call<T>(
    schema: z.ZodType<T>,
    path: string,
    post?: object | null,
  ) {
    const response = await raw(path, post);
    const payload: unknown = await response.json().catch((error) => {
      if (post !== undefined || !(error instanceof SyntaxError)) throw error;
      return null;
    });
    const parsed = schema.safeParse(payload);
    active.throwIfAborted();
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const label = path.startsWith("wham/")
        ? "account"
        : path.startsWith("tbo")
          ? "directory"
          : "room";
      const field = issue.path.at(-1);
      const known = [
        "id",
        "items",
        "account_ordering",
        "accounts",
        "aeon_id",
        "display_name",
        "created_at",
        "content",
        "members",
        "membership_status",
        "message",
        "permissions",
        "cursor",
      ];
      throw new DotsError(
        "Unexpected Dots " +
          label +
          " response" +
          (typeof field === "string" && known.includes(field)
            ? " (" + field + ")"
            : "") +
          ".",
      );
    }
    return parsed.data;
  }
  async function verify() {
    const { accounts, account_ordering: order } = await call(
      inventory,
      "wham/accounts/check",
    );
    let selected;
    if (Array.isArray(accounts)) {
      const hits = accounts.filter((a) => a.id === account);
      if (hits.length === 1) selected = hits[0];
    } else if (
      order &&
      new Set(order).size === order.length &&
      order.every(
        (i) => i !== "default" && accounts[i]?.account.account_id === i,
      ) &&
      Object.entries(accounts).every(
        ([k, v]) =>
          (k === "default" || v.account.account_id === k) &&
          order.includes(v.account.account_id),
      ) &&
      order.includes(account)
    ) {
      const item = accounts[account];
      selected = {
        ...item.account,
        can_access_with_session: item.can_access_with_session,
      };
    }
    if (
      !selected ||
      selected.structure !== "personal" ||
      selected.is_deactivated ||
      selected.is_fedramp_compliant_workspace ||
      selected.workspace_backend_origin === "https://gov.chatgpt.com" ||
      selected.can_access_with_session === false
    )
      throw new DotsError("Dots requires an active personal ChatGPT account.");
  }
  async function list() {
    await verify();
    let checkPrimary = true;
    const dots = new Map<string, Dot>();
    const cursors = new Set<string>();
    let cursor: string | null | undefined;
    do {
      const data = await call(
        catalog,
        "tbo?limit=25&include_room_preview=false" +
          (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      for (const d of data.items) {
        if (d.is_primary != null) checkPrimary = false;
        if (
          d.status === "deleting" ||
          !["personal", "shared"].includes(d.scope ?? "personal")
        )
          continue;
        const portrait = encodeAppearance(d.avatar_manifest);
        dots.set(d.id, {
          id: d.id,
          name: d.display_name,
          shared: d.scope === "shared",
          primary: !!d.is_primary,
          paused: !!d.is_paused,
          ...(portrait ? { portrait } : {}),
        });
      }
      cursor = data.cursor;
      if (cursor) {
        if (cursors.has(cursor) || cursors.size >= 40)
          throw new DotsError("Could not finish loading the Dot list.");
        cursors.add(cursor);
      }
    } while (cursor);
    if (checkPrimary && dots.size) {
      const primary = await call(
        z.object({ profile: entry.nullish() }),
        "tbo/primary",
      ).catch(() => null);
      if (primary?.profile) {
        const d = dots.get(primary.profile.id);
        if (d) d.primary = true;
      }
    }
    active.throwIfAborted();
    return [...dots.values()].sort(
      (a, b) => Number(b.primary) - Number(a.primary),
    );
  }
  function bound(b: Binding) {
    if (
      b.user !== user ||
      b.account !== account ||
      !roomId.safeParse(b.room).success
    )
      throw new DotsError("This thread belongs to another account or room.");
    return "messaging/rooms/" + b.room;
  }
  function validate(b: Binding, r: z.infer<typeof room>) {
    if (
      r.id !== b.room ||
      r.aeon_id !== b.dot.id ||
      r.members.length !== 2 ||
      !r.members.some((m) => !m.aeon_id && m.account_user_id === user) ||
      !r.members.some(
        (m) =>
          m.aeon_id === b.dot.id &&
          m.account_user_id === b.member &&
          m.account_user_id !== user,
      )
    )
      throw new DotsError("The Dot or room membership changed.");
  }
  async function check(b: Binding) {
    validate(b, await call(room, bound(b)));
  }
  async function open(dot: Dot): Promise<Binding> {
    const d = await call(entry, "tbo/" + key.parse(dot.id));
    if (
      d.id !== dot.id ||
      d.status === "deleting" ||
      (d.scope ?? "personal") !== (dot.shared ? "shared" : "personal")
    )
      throw new DotsError("The selected Dot changed.");
    const id = dot.shared
      ? (
          await call(
            z.object({ id: roomId }),
            "messaging/dots/" + d.id + "/dm",
            null,
          )
        ).id
      : roomId.safeParse(d.messaging_room_id).data;
    if (!id)
      throw new DotsError("The selected Dot has no valid messaging room.");
    const r = await call(room, "messaging/rooms/" + id);
    const portrait = encodeAppearance(d.avatar_manifest);
    const b = {
      dot: portrait ? { ...dot, portrait } : dot,
      room: id,
      member:
        r.members.find((m) => m.aeon_id === dot.id)?.account_user_id ?? "",
      user,
      account,
    };
    validate(b, r);
    return b;
  }
  async function history(b: Binding, after?: string, before?: string) {
    const data = await call(
      page,
      bound(b) +
        "/messages?limit=20" +
        (after
          ? "&after=" + encodeURIComponent(after)
          : before
            ? "&before=" + encodeURIComponent(before)
            : ""),
    );
    const items = data.items
      .flatMap((m) => {
        if (
          m.deleted_at ||
          m.role !== "user" ||
          (m.account_user_id !== user && m.account_user_id !== b.member)
        )
          return [];
        const attachments = m.content?.attachments ?? [];
        const calls = attachments.flatMap(callDetails);
        const files = attachments.flatMap(fileDetails);
        const groups = attachments
          .map(readPost)
          .filter((group) => group.length);
        const posts = groups.flat();
        const options =
          m.account_user_id === b.member
            ? m.message_metadata?.option_picker
            : null;
        const body = m.content?.text?.trim() ?? "";
        const pending =
          calls.length > 0 &&
          (m.generation?.status === "in_progress" ||
            /^Summarizing your call(?:…|\.{3})$/i.test(body));
        const summary = [
          pending ? null : body,
          attachments.length > calls.length + files.length + groups.length
            ? "[Attachment]"
            : null,
        ]
          .filter(Boolean)
          .join("\n");
        const call =
          calls.length && m.account_user_id === user
            ? { calls, summary, pending }
            : null;
        const caption = [
          ...calls.map(({ label, duration }) =>
            duration ? label + " · " + duration : label,
          ),
          summary,
        ]
          .filter(Boolean)
          .join("\n");
        const media: Attachments | null =
          files.length || posts.length || options
            ? {
                messageId: m.id,
                caption,
                files,
                ...(posts.length ? { posts } : {}),
                ...(options ? { picker: options } : {}),
              }
            : null;
        const text =
          [caption, ...posts.map(postText), ...(options?.options ?? [])]
            .filter(Boolean)
            .join("\n") || files.map((f) => f.name).join("\n");
        return text
          ? [
              {
                id: m.id,
                mine: m.account_user_id === user,
                call,
                attachments: media,
                text,
                at: Date.parse(m.created_at),
                request: m.request_id,
                reactions: [user, b.member].flatMap((id) => {
                  const value = emoji.safeParse(m.reactions?.[id]);
                  return value.success ? [value.data] : [];
                }),
              },
            ]
          : [];
      })
      .sort((a, b) => a.at - b.at);
    return {
      items,
      older:
        data.prev_cursor ||
        (data.items.length === 20 ? data.items[0].id : null),
      more: !!data.next_cursor || data.items.length === 20,
      cursor: data.next_cursor || data.items.at(-1)?.id || after || null,
    };
  }
  async function archive(b: Binding) {
    const latest = await history(b);
    const pages = [latest.items];
    const visited = new Set<string>();
    let before = latest.older;
    while (before) {
      if (visited.has(before))
        throw new DotsError(
          "Dots repeated an older history cursor. Retry sync.",
        );
      visited.add(before);
      const older = await history(b, undefined, before);
      pages.push(older.items);
      before = older.older;
    }
    const unique = new Map<string, (typeof latest.items)[number]>();
    for (const batch of pages.reverse())
      for (const m of batch) unique.set(m.id, m);
    return {
      items: [...unique.values()].sort((a, b) => a.at - b.at),
      cursor: latest.cursor,
      more: false,
    };
  }
  async function send(b: Binding, text: string, id: string, choice?: Choice) {
    const ack = await call(message, bound(b) + "/messages", {
      content: { text, attachments: [] },
      ...(choice
        ? {
            reply_to: { message_id: choice.messageId },
            message_metadata: {
              option_picker: { selection: choice.selection },
            },
          }
        : {}),
      request_id: id,
      idempotency_token: id,
    });
    if (
      ack.request_id !== id ||
      ack.account_user_id !== user ||
      ack.role !== "user" ||
      ack.deleted_at
    )
      throw new DotsError(
        "Could not confirm delivery. Check recent messages before retrying.",
      );
    return ack.id;
  }
  async function personal(b: Binding) {
    bound(b);
    if (b.dot.shared) throw new DotsError("Choose a personal Dot.");
    const path = "tbo/" + key.parse(b.dot.id);
    const dot = await call(entry, path);
    if (
      dot.id !== b.dot.id ||
      dot.messaging_room_id !== b.room ||
      (dot.scope ?? "personal") !== "personal" ||
      dot.status === "deleting" ||
      dot.is_paused ||
      dot.created_by_me === false
    )
      throw new DotsError("This Dot is not available.");
    return { path, dot };
  }
  async function voice(b: Binding, offer: string, ready: () => Promise<void>) {
    const { path, dot } = await personal(b);
    await ready();
    const response = await raw(path + "/voice/calls", {
      sdp: audioSdp.parse(offer),
    });
    const callId = response.headers
      .get("location")
      ?.split("?")[0]
      .split("/")
      .at(-1);
    if (!callId || !/^(?:rtc|live)_[a-zA-Z0-9_.~-]{1,256}$/.test(callId))
      throw new DotsError("ChatGPT did not return a voice call ID.");
    const route = path + "/voice/calls/" + callId;
    async function control(action: "attach" | "stop") {
      const r = await raw(route + "/" + action, null);
      await r.body?.cancel();
    }
    try {
      const root = response.headers.get("OpenAI-Root-Thread-ID");
      const owner =
        response.headers.get("OpenAI-Voice-Attachment-Owner") ?? "client";
      if (
        (root &&
          dot.active_root_thread_id &&
          root !== dot.active_root_thread_id) ||
        !["client", "voice-backend"].includes(owner)
      )
        throw new DotsError("ChatGPT returned an unexpected call destination.");
      const answer = audioSdp.safeParse(await response.text());
      if (!answer.success)
        throw new DotsError("ChatGPT did not return a valid audio connection.");
      return {
        answer: answer.data,
        attach: async () => {
          if (owner === "client") await control("attach");
        },
        stop: () => control("stop"),
      };
    } catch (e) {
      await control("stop").catch(() => {});
      throw e;
    }
  }
  async function activity(b: Binding) {
    bound(b);
    const path = "tbo/" + key.parse(b.dot.id);
    const d = await call(entry, path);
    if (d.id !== b.dot.id || d.status === "deleting") return null;
    const allowed = b.dot.shared
      ? d.scope === "shared" && d.permissions?.includes("chatgpt.orbit.manage")
      : (d.scope ?? "personal") === "personal" &&
        d.messaging_room_id === b.room &&
        d.created_by_me !== false &&
        !d.service_account_account_user_id &&
        !!d.active_root_thread_id;
    if (!allowed) return null;
    const data = await call(tasks, path + "/automations?limit=100");
    return data.items.flatMap((t) => {
      const title = t.display_title?.trim() || t.title?.trim();
      const watch = t.timing_mode === "condition_watch";
      if (
        !title ||
        (!watch && t.executor !== "local" && !t.next_run_times.length)
      )
        return [];
      return [
        {
          id: t.id,
          title,
          status: !t.is_enabled
            ? "Paused"
            : watch
              ? "Monitoring"
              : t.display_schedule?.trim() || "Scheduled",
          paused: !t.is_enabled,
        },
      ];
    });
  }
  return {
    connector: connector(raw),
    async file(b: Binding, id: string) {
      const info = await call(
        location,
        bound(b) + "/files/" + fileId.parse(id),
      );
      if (info.id !== id) throw new DotsError("Unexpected Dot file.");
      return download(info, raw, request, active);
    },
    verify,
    list,
    open,
    check,
    personal,
    history,
    archive,
    send,
    activity,
    voice,
    async socket() {
      const result = await call(
        z.object({ websocket_url: z.string() }),
        "celsius/ws/user",
      );
      return result.websocket_url;
    },
    active,
  };
}
export type Api = ReturnType<typeof client>;
