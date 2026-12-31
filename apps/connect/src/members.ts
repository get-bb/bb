import { and, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import {
  auditLog,
  first,
  server,
  serverMember,
  user,
  type ConnectDb,
} from "@bb/connect-db";
import { openGateDb } from "./connect-db.js";
import { jsonResponse, methodNotAllowed } from "./json-response.js";
import { MACHINE_CREDENTIAL_HEADER } from "./protocol-headers.js";
import { resolvePresentedServer } from "./servers.js";
import { SettledLookupCache } from "./session.js";
import type { Env } from "./tunnel-do.js";

/** Other people's accounts that may open somebody's server. */

const MEMBER_TTL_MS = 60_000;
export const MAX_SERVER_MEMBERS = 500;

const memberCache = new SettledLookupCache<boolean>();
const memberKey = (serverId: string, userId: string) => `${serverId}:${userId}`;

export function isServerMember(
  db: ConnectDb,
  serverId: string,
  userId: string,
): Promise<boolean> {
  const now = Date.now();
  return memberCache.read(memberKey(serverId, userId), {
    now,
    // Someone who has just joined comes in at once, so a no isn't kept.
    expires: (isMember) => (isMember ? now + MEMBER_TTL_MS : now),
    load: async () =>
      (await first(
        db
          .select({ userId: serverMember.userId })
          .from(serverMember)
          .where(
            and(
              eq(serverMember.serverId, serverId),
              eq(serverMember.userId, userId),
            ),
          )
          .limit(1),
      )) !== undefined,
  });
}

export async function accountName(
  db: ConnectDb,
  userId: string,
): Promise<string | null> {
  const row = await first(
    db
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1),
  );
  return row?.name ?? null;
}

/** Called when a server says that this account just used an invite. */
export async function admitServerMember(
  db: ConnectDb,
  args: { serverId: string; userId: string; now?: Date },
): Promise<void> {
  const { serverId, userId, now = new Date() } = args;
  const added = await db
    .insert(serverMember)
    .values({ serverId, userId, createdAt: now })
    .onConflictDoNothing()
    .returning({ userId: serverMember.userId });
  memberCache.delete(memberKey(serverId, userId));
  if (added.length === 0) return;
  await db.insert(auditLog).values({
    id: crypto.randomUUID(),
    userId,
    action: "server-joined",
    detail: JSON.stringify({ serverId }),
    createdAt: now,
  });
}

export interface ServerMembersUpdate {
  accounts: readonly string[];
  acceptsJoins: boolean;
}

/** The server sends its whole list, so a lost update repairs itself. */
export async function replaceServerMembers(
  db: ConnectDb,
  owner: { serverId: string; userId: string },
  { accounts, acceptsJoins }: ServerMembersUpdate,
  now: Date = new Date(),
): Promise<void> {
  const { serverId, userId: ownerUserId } = owner;
  const removed = await db.transaction(async (tx) => {
    await tx
      .update(server)
      .set({ acceptsJoins })
      .where(
        and(eq(server.id, serverId), ne(server.acceptsJoins, acceptsJoins)),
      );
    const gone = await tx
      .delete(serverMember)
      .where(
        and(
          eq(serverMember.serverId, serverId),
          accounts.length === 0
            ? undefined
            : notInArray(serverMember.userId, [...accounts]),
        ),
      )
      .returning({ userId: serverMember.userId });
    if (accounts.length > 0) {
      // Through the user table, so an account that is gone is left out.
      await tx
        .insert(serverMember)
        .select(
          tx
            .select({
              serverId: sql<string>`${serverId}`.as("server_id"),
              userId: user.id,
              createdAt: sql<Date>`${now.getTime()}::bigint`.as("created_at"),
            })
            .from(user)
            .where(
              and(inArray(user.id, [...accounts]), ne(user.id, ownerUserId)),
            ),
        )
        .onConflictDoNothing();
    }
    return gone;
  });
  for (const { userId } of removed)
    memberCache.delete(memberKey(serverId, userId));
}

export function parseMembersUpdate(body: unknown): ServerMembersUpdate | null {
  if (typeof body !== "object" || body === null) return null;
  const accounts: unknown = Reflect.get(body, "accounts");
  const acceptsJoins: unknown = Reflect.get(body, "acceptsJoins");
  if (
    typeof acceptsJoins !== "boolean" ||
    !Array.isArray(accounts) ||
    accounts.length > MAX_SERVER_MEMBERS ||
    !accounts.every(
      (id): id is string =>
        typeof id === "string" && id.length > 0 && id.length <= 128,
    )
  )
    return null;
  return { accounts, acceptsJoins };
}

export async function handleSetServerMembers(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db } = openGateDb(env);
  const presented = await resolvePresentedServer(
    request.headers.get(MACHINE_CREDENTIAL_HEADER) ?? "",
    db,
  );
  if (presented === null) return jsonResponse({ error: "unauthorized" }, 401);
  const update = parseMembersUpdate(await request.json().catch(() => null));
  if (update === null) return jsonResponse({ error: "invalid_request" }, 400);
  await replaceServerMembers(
    db,
    { serverId: presented.server.id, userId: presented.userId },
    update,
  );
  return jsonResponse({ ok: true }, 200);
}
