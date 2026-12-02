import { definePlugin, deny, fail } from "@do-code/plugin";
import type { TrustedDatabase, TrustedServerApi } from "@do-code/plugin/trusted";
import { randomToken, sha256 } from "../remote/signing.ts";
import {
  MAX_MCP_CLIENTS,
  MCP_ACCESS,
  MCP_REFRESH_PREFIX,
  MCP_TOKEN_PREFIX,
  mcp,
  type McpAccess,
  type McpClient,
  type McpIssued,
  type McpRefused,
} from "./contract.ts";

export type McpOptions = {
  /** How long an access token lasts. The agent refreshes it after. */
  accessTtlMs?: number;
  /** How long a refresh token lasts unused. Each refresh starts it again. */
  refreshTtlMs?: number;
  /** How long an approved sign-in waits for the agent to trade it. */
  codeTtlMs?: number;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** A sign-in's last use is written at most this often: it is for people to look at. */
const LAST_USED_EVERY_MS = 60_000;
const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

type GrantRow = {
  id: string;
  user_id: string;
  workspace_id: string;
  client_id: string;
  client_name: string;
  redirect_host: string;
  access: string;
  access_expires_at: number;
  refresh_expires_at: number;
  created_at: number;
  last_used_at: number | null;
};
const GRANT_COLUMNS =
  "id, user_id, workspace_id, client_id, client_name, redirect_host, access, access_expires_at, refresh_expires_at, created_at, last_used_at";

type CodeRow = {
  code_hash: string;
  user_id: string;
  workspace_id: string;
  client_id: string;
  client_name: string;
  redirect_uri: string;
  code_challenge: string;
  resource: string;
  access: string;
  expires_at: number;
};

const accessOf = (value: string): McpAccess =>
  (MCP_ACCESS as readonly string[]).includes(value) ? (value as McpAccess) : "read-only";

const toClient = (row: GrantRow): McpClient => ({
  id: row.id,
  name: row.client_name,
  redirectHost: row.redirect_host,
  access: accessOf(row.access),
  workspaceId: row.workspace_id,
  createdBy: row.user_id,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
});

/** RFC 7636: the S256 challenge of a verifier, base64url without padding. */
async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

const refused = (error: McpRefused["error"], description: string): McpRefused => ({
  ok: false,
  error,
  description,
});

function implement(bb: TrustedServerApi, db: TrustedDatabase, options: McpOptions): void {
  const accessTtl = options.accessTtlMs ?? DAY_MS;
  const refreshTtl = options.refreshTtlMs ?? 90 * DAY_MS;
  const codeTtl = options.codeTtlMs ?? 60_000;
  const isAdmin = (role: string) => role !== "member";
  /** Nothing signed in with a token, of either kind, manages who is signed in. */
  const notByToken = (caller: { token?: unknown; via: readonly string[] }) => {
    if (caller.token !== undefined || caller.via.some((step) => step.startsWith("token:"))) {
      deny("Agents signed in over MCP cannot be managed with a token");
    }
  };

  /** New tokens for a grant, which replace whatever it had. */
  const issue = async (grantId: string, access: McpAccess): Promise<McpIssued> => {
    const now = bb.now();
    const accessToken = MCP_TOKEN_PREFIX + randomToken();
    const refreshToken = MCP_REFRESH_PREFIX + randomToken();
    await db.run(
      `UPDATE docode_mcp_grants
          SET access_hash = ?, access_expires_at = ?, refresh_hash = ?, refresh_expires_at = ?
        WHERE id = ?`,
      await sha256(accessToken),
      now + accessTtl,
      await sha256(refreshToken),
      now + refreshTtl,
      grantId,
    );
    return {
      ok: true,
      accessToken,
      refreshToken,
      expiresIn: Math.floor(accessTtl / 1000),
      access,
    };
  };

  bb.implement(mcp.clients, async (_input, { caller }) => {
    notByToken(caller);
    const rows = await db.all<GrantRow>(
      `SELECT ${GRANT_COLUMNS} FROM docode_mcp_grants
        WHERE workspace_id = ? AND (user_id = ? OR ? = 1) AND refresh_expires_at > ?
        ORDER BY created_at`,
      caller.workspace ?? "",
      caller.user ?? "",
      isAdmin(caller.role) ? 1 : 0,
      bb.now(),
    );
    return { clients: rows.map(toClient) };
  });

  bb.implement(mcp.revoke, async ({ clientId }, { caller }) => {
    notByToken(caller);
    const row = await db.get<GrantRow>(
      `SELECT ${GRANT_COLUMNS} FROM docode_mcp_grants WHERE id = ? AND workspace_id = ?`,
      clientId,
      caller.workspace ?? "",
    );
    if (row === undefined || (row.user_id !== caller.user && !isAdmin(caller.role))) {
      return fail("not_found", "There is no such agent");
    }
    await db.run("DELETE FROM docode_mcp_grants WHERE id = ?", row.id);
    bb.changed(mcp.clients);
    return { ok: true };
  });

  bb.implement(mcp.approve, async (input) => {
    const now = bb.now();
    const code = randomToken();
    // Codes nobody traded are of no use to anyone: they go whenever another is made.
    await db.run("DELETE FROM docode_mcp_codes WHERE expires_at <= ?", now);
    await db.run(
      `INSERT INTO docode_mcp_codes (code_hash, user_id, workspace_id, client_id, client_name,
         redirect_uri, code_challenge, resource, access, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      await sha256(code),
      input.userId,
      input.workspaceId,
      input.clientId,
      input.clientName,
      input.redirectUri,
      input.codeChallenge,
      input.resource,
      input.access,
      now + codeTtl,
    );
    return { code };
  });

  bb.implement(mcp.exchange, async (input) => {
    const hash = await sha256(input.code);
    const row = await db.get<CodeRow>("SELECT * FROM docode_mcp_codes WHERE code_hash = ?", hash);
    // A code that was presented is spent, even when what came with it was wrong (RFC 6749 §4.1.2).
    if (row !== undefined) await db.run("DELETE FROM docode_mcp_codes WHERE code_hash = ?", hash);
    const now = bb.now();
    if (
      row === undefined ||
      row.expires_at <= now ||
      row.client_id !== input.clientId ||
      row.redirect_uri !== input.redirectUri ||
      row.resource !== input.resource ||
      !CODE_VERIFIER.test(input.codeVerifier) ||
      (await challengeOf(input.codeVerifier)) !== row.code_challenge
    ) {
      return refused("invalid_grant", "The authorization code is invalid or expired.");
    }
    let redirectHost: string;
    try {
      redirectHost = new URL(row.redirect_uri).host;
    } catch {
      redirectHost = row.redirect_uri;
    }
    // An agent signed in again (Claude Code after `/mcp` → re-authenticate) takes the place of
    // its last sign-in here, rather than piling up beside it.
    await db.run(
      "DELETE FROM docode_mcp_grants WHERE user_id = ? AND workspace_id = ? AND client_id = ?",
      row.user_id,
      row.workspace_id,
      row.client_id,
    );
    const held = await db.all<{ id: string }>(
      `SELECT id FROM docode_mcp_grants WHERE user_id = ? AND workspace_id = ?
        ORDER BY COALESCE(last_used_at, created_at) DESC`,
      row.user_id,
      row.workspace_id,
    );
    for (const old of held.slice(MAX_MCP_CLIENTS - 1)) {
      await db.run("DELETE FROM docode_mcp_grants WHERE id = ?", old.id);
    }
    const id = `mcp_${randomToken(9)}`;
    // Placeholders, replaced at once by `issue`: the hashes are unique, so each is random.
    await db.run(
      `INSERT INTO docode_mcp_grants (id, user_id, workspace_id, client_id, client_name,
         redirect_host, access, access_hash, access_expires_at, refresh_hash, refresh_expires_at,
         created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, NULL)`,
      id,
      row.user_id,
      row.workspace_id,
      row.client_id,
      row.client_name,
      redirectHost,
      row.access,
      `pending:${randomToken()}`,
      `pending:${randomToken()}`,
      now,
    );
    const issued = await issue(id, accessOf(row.access));
    bb.changed(mcp.clients);
    return issued;
  });

  bb.implement(mcp.refresh, async ({ refreshToken, clientId }) => {
    if (!refreshToken.startsWith(MCP_REFRESH_PREFIX)) {
      return refused("invalid_grant", "The refresh token is invalid or expired.");
    }
    const row = await db.get<GrantRow>(
      `SELECT ${GRANT_COLUMNS} FROM docode_mcp_grants WHERE refresh_hash = ?`,
      await sha256(refreshToken),
    );
    if (row === undefined || row.refresh_expires_at <= bb.now() || row.client_id !== clientId) {
      return refused("invalid_grant", "The refresh token is invalid or expired.");
    }
    return issue(row.id, accessOf(row.access));
  });

  bb.implement(mcp.resolve, async ({ secret }) => {
    if (!secret.startsWith(MCP_TOKEN_PREFIX)) return null;
    const row = await db.get<GrantRow>(
      `SELECT ${GRANT_COLUMNS} FROM docode_mcp_grants WHERE access_hash = ?`,
      await sha256(secret),
    );
    const now = bb.now();
    if (row === undefined || row.access_expires_at <= now) return null;
    if (row.last_used_at === null || now - row.last_used_at > LAST_USED_EVERY_MS) {
      await db.run("UPDATE docode_mcp_grants SET last_used_at = ? WHERE id = ?", now, row.id);
    }
    const access = accessOf(row.access);
    return {
      tokenId: row.id,
      userId: row.user_id,
      workspaceId: row.workspace_id,
      scope: access === "read-only" ? ("read" as const) : ("write" as const),
      access,
      clientName: row.client_name,
    };
  });
}

export function createMcpPlugin(options: McpOptions = {}) {
  return definePlugin({
    manifest: {
      id: "mcp",
      name: "MCP server",
      description:
        "Lets agents outside Do Code (Claude Code, Codex, ChatGPT) sign in with OAuth and start, message and read threads through the Model Context Protocol.",
    },
    contracts: [mcp],
    server(bb: TrustedServerApi) {
      if (bb.realm === "app" && bb.db !== null) implement(bb, bb.db, options);
    },
  });
}

export const mcpPlugin = createMcpPlugin();
