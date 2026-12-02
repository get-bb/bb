import type { Caller } from "@do-code/plugin"

/**
 * Who a request is from, as it travels from the gateway to an actor. An actor trusts its
 * gateway, which has checked the session and the app database, so this is only ever what the
 * gateway wrote: a client cannot set it.
 */
export type WireCaller = Caller

/** Header in which the gateway tells an actor who a request is from. */
export const CALLER_HEADER = "x-docode-caller"
/** Header in which the gateway tells an actor the address the app was reached at. */
export const APP_ORIGIN_HEADER = "x-docode-origin"

/** Header values are ASCII, and a name is not. */
export const encodeCaller = (caller: WireCaller): string =>
  encodeURIComponent(JSON.stringify(caller))

const ROLES = ["owner", "admin", "member", "system"]
const DOORS = ["app", "cli", "agent", "http", "webhook", "system"]

/** The caller of a request, or undefined when the gateway named none or it cannot be read. */
export function readCaller(request: Request): WireCaller | undefined {
  const value = request.headers.get(CALLER_HEADER)
  if (value === null) return undefined
  try {
    const parsed = JSON.parse(decodeURIComponent(value)) as Partial<WireCaller> | null
    if (parsed === null || typeof parsed !== "object") return undefined
    if (!ROLES.includes(parsed.role as string) || !DOORS.includes(parsed.door as string)) {
      return undefined
    }
    const text = (field: unknown) => (typeof field === "string" && field !== "" ? field : null)
    const token = parsed.token
    return {
      // An API token stays with the call wherever it is carried, so a write it sets off in an
      // actor is still known to have come through it.
      ...(typeof token === "object" &&
      token !== null &&
      typeof token.id === "string" &&
      typeof token.workspaceId === "string" &&
      (token.scope === "read" || token.scope === "write")
        ? { token: { id: token.id, scope: token.scope, workspaceId: token.workspaceId } }
        : {}),
      user: text(parsed.user),
      role: parsed.role!,
      door: parsed.door!,
      workspace: text(parsed.workspace),
      thread: text(parsed.thread),
      person: parsed.person === true,
      via: Array.isArray(parsed.via)
        ? parsed.via.filter((id): id is string => typeof id === "string")
        : [],
    }
  } catch {
    return undefined
  }
}

export type Sender = { id: string; name: string }

const escapeAttribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
const unescapeAttribute = (value: string) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")

/**
 * The note that travels with a sent message, for the model: when it was sent and, where the
 * thread is shared, by whom. The sender's name is theirs to choose, so it is written as an
 * attribute's value and cannot end the tag.
 */
export function sentMeta(
  sentAt: string,
  from: Sender | undefined,
  via?: { name: string },
): string {
  const who =
    from === undefined
      ? ""
      : ` from="${escapeAttribute(from.name.replace(/\s+/g, " ").trim().slice(0, 80))}" from_id="${escapeAttribute(from.id)}"`
  // A message a person sent with one click on a plugin's page, in words the plugin wrote.
  const through =
    via === undefined
      ? ""
      : ` via="${escapeAttribute(via.name.replace(/\s+/g, " ").trim().slice(0, 80))}"`
  return `<meta sent_at="${escapeAttribute(sentAt)}"${who}${through}/>`
}

/** Who sent a message, read back out of the note that travelled with it. */
export function senderOf(meta: string): Sender | undefined {
  if (!meta.startsWith("<meta sent_at=")) return undefined
  const id = / from_id="([^"]*)"/.exec(meta)?.[1]
  const name = / from="([^"]*)"/.exec(meta)?.[1]
  if (id === undefined || name === undefined) return undefined
  return { id: unescapeAttribute(id), name: unescapeAttribute(name) }
}

/**
 * The note that travels with a message from another thread, for the model: which thread it is
 * from, and what to make of it.
 */
export function threadMeta(from: Sender, note: string): string {
  return `<meta kind="thread" from="${escapeAttribute(from.name)}" from_thread="${escapeAttribute(from.id)}">${note}</meta>`
}

/** Which thread sent a message, read back out of the note that travelled with it. */
export function threadSenderOf(meta: string): Sender | undefined {
  if (!meta.startsWith('<meta kind="thread" from="')) return undefined
  const head = meta.slice(0, meta.indexOf(">"))
  const id = / from_thread="([^"]*)"/.exec(head)?.[1]
  const name = / from="([^"]*)"/.exec(head)?.[1]
  if (id === undefined || name === undefined) return undefined
  return { id: unescapeAttribute(id), name: unescapeAttribute(name) }
}
