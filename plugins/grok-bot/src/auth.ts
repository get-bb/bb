import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Status } from "../contract";

export const origin = "https://api2.cursor.sh";
const website = "https://cursor.com";
const loginMinutes = 15;

const credentials = z.object({
  access: z.string().min(1),
  refresh: z.string().min(1),
  team: z.number().int().positive().nullable(),
});
type Credentials = z.infer<typeof credentials>;
const claims = z.object({ sub: z.string().min(1), exp: z.number() });
const approved = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  selectedTeamId: z.number().int().positive().nullish(),
});
const refreshed = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).nullish(),
});

export function identity(access: string) {
  try {
    const { sub, exp } = claims.parse(
      JSON.parse(Buffer.from(access.split(".")[1], "base64url").toString()),
    );
    return { user: sub, expires: exp * 1000 };
  } catch {
    throw new Error("This sign-in is not supported.");
  }
}

export function createAuth(
  directory: string,
  changed: () => void,
  request: typeof fetch = (...args) => fetch(...args),
  pollMs = 3000,
) {
  const file = join(directory, "grok-bot-login.json");
  let current: Credentials | undefined;
  let error: string | null = null;
  let session = new AbortController();
  let pending = false;
  let refreshing: Promise<void> | undefined;
  try {
    const saved = credentials.parse(JSON.parse(readFileSync(file, "utf8")));
    identity(saved.access);
    current = saved;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      error = "Sign in again to reconnect Grok Bot.";
  }

  function save(value: Credentials, signal: AbortSignal) {
    signal.throwIfAborted();
    identity(value.access);
    const tmp = file + "." + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
    current = value;
  }
  function post(path: string, body: object, signal: AbortSignal) {
    return request(origin + path, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
  }
  function cancel() {
    session.abort();
    session = new AbortController();
    pending = false;
    current = undefined;
    refreshing = undefined;
    error = null;
  }

  async function waitForApproval(
    uuid: string,
    verifier: string,
    signal: AbortSignal,
  ) {
    for (;;) {
      await sleep(pollMs, undefined, { signal });
      const response = await post(
        "/auth/poll",
        { uuid, verifier },
        signal,
      ).catch(() => null);
      signal.throwIfAborted();
      if (response?.ok) {
        const result = approved.parse(await response.json());
        return {
          access: result.accessToken,
          refresh: result.refreshToken,
          team: result.selectedTeamId ?? null,
        };
      }
      await response?.body?.cancel();
      if (response?.status === 403) throw new Error("Sign-in was denied");
    }
  }

  return {
    async connect() {
      if (current || pending)
        throw new Error("Disconnect or cancel the previous sign-in first.");
      pending = true;
      error = null;
      changed();
      const active = session;
      const signal = AbortSignal.any([
        active.signal,
        AbortSignal.timeout(loginMinutes * 60_000),
      ]);
      function settle(message: string | null) {
        if (session !== active) return;
        pending = false;
        error = message;
        changed();
      }
      try {
        const verifier = randomBytes(32).toString("base64url");
        const challenge = createHash("sha256")
          .update(verifier)
          .digest("base64url");
        const uuid = randomUUID();
        const response = await post(
          "/auth/login_intent",
          { uuid, challenge, deviceName: "bb", platform: process.platform },
          signal,
        );
        if (!response.ok) throw new Error("Sign-in unavailable");
        const { shortCode } = z
          .object({ shortCode: z.string().regex(/^[A-Za-z0-9-]{4,20}$/) })
          .parse(await response.json());
        const url = new URL("/loginDeepControl", website);
        url.search = new URLSearchParams({
          challenge,
          uuid,
          mode: "login",
          redirectTarget: "cli",
          supportsSelectedTeamLogin: "true",
        }).toString();
        void waitForApproval(uuid, verifier, signal)
          .then((value) => {
            save(value, signal);
            settle(null);
          })
          .catch(() => settle("Sign-in was denied or expired. Try again."));
        return { code: shortCode, url: url.href };
      } catch {
        settle("Could not start sign-in. Try again.");
        throw new Error("Could not start Grok Bot sign-in.");
      }
    },
    disconnect() {
      rmSync(file, { force: true });
      cancel();
      changed();
      return true;
    },
    async read() {
      if (!current)
        throw new Error("Sign in under Settings → Plugins → Grok Bot.");
      const { signal } = session;
      const saved = current;
      const old = identity(saved.access);
      if (old.expires < Date.now() + 5 * 60_000) {
        refreshing ??= (async () => {
          const response = await post(
            "/oauth/token",
            { grant_type: "refresh_token", refresh_token: saved.refresh },
            signal,
          );
          if (!response.ok) throw new Error("Refresh failed");
          const next = refreshed.parse(await response.json());
          if (identity(next.access_token).user !== old.user)
            throw new Error("Account changed");
          save(
            {
              access: next.access_token,
              refresh: next.refresh_token ?? saved.refresh,
              team: saved.team,
            },
            signal,
          );
          if (error) {
            error = null;
            changed();
          }
        })()
          .catch(() => {
            if (!signal.aborted && !error) {
              error =
                "Could not refresh the sign-in. If this persists, disconnect and sign in again.";
              changed();
            }
            throw new Error("Grok Bot sign-in expired.");
          })
          .finally(() => {
            if (!signal.aborted) refreshing = undefined;
          });
        await refreshing;
      }
      signal.throwIfAborted();
      return {
        user: old.user,
        access: current.access,
        team: current.team,
        signal,
      };
    },
    dispose: cancel,
    status: (): Status => ({ connected: !!current, waiting: pending, error }),
  };
}
export type Session = Awaited<
  ReturnType<ReturnType<typeof createAuth>["read"]>
>;
