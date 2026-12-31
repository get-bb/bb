import { readFileSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { OAuthCredential } from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { z } from "zod";
import type { Status } from "../contract";

const credentials = z.object({
  type: z.literal("oauth"),
  access: z.string().min(1),
  refresh: z.string().min(1),
  expires: z.number(),
  accountId: z.string().min(1),
});
const identity = z.object({
  chatgpt_account_id: z.string().min(1),
  chatgpt_user_id: z.string().min(1).optional(),
  user_id: z.string().min(1).optional(),
  chatgpt_account_is_fedramp: z.literal(false).optional(),
});
export function account(c: OAuthCredential) {
  try {
    const parsed = credentials.parse(c);
    const claims = identity.parse(
      JSON.parse(
        Buffer.from(parsed.access.split(".")[1], "base64url").toString(),
      )["https://api.openai.com/auth"],
    );
    const user = claims.chatgpt_user_id ?? claims.user_id;
    if (user && claims.chatgpt_account_id === parsed.accountId)
      return { user, account: parsed.accountId };
  } catch {}
  throw new Error(
    "This login is not supported. Use your personal ChatGPT account.",
  );
}
function deviceOAuth() {
  registerBunOAuthFlows();
  return openaiCodexProvider().auth.oauth;
}
export function createAuth(
  directory: string,
  changed: () => void,
  oauth = deviceOAuth(),
) {
  if (!oauth) throw new Error("ChatGPT sign-in unavailable");
  const file = join(directory, "dots-login.json");
  const provider = oauth;
  let current: OAuthCredential | undefined;
  let error: string | null = null;
  let session = new AbortController();
  let pending = false;
  let refreshing: Promise<OAuthCredential> | undefined;
  try {
    const saved = credentials.parse(JSON.parse(readFileSync(file, "utf8")));
    account(saved);
    current = saved;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      error = "Sign in again to reconnect Dots.";
  }
  function save(value: OAuthCredential, signal: AbortSignal) {
    signal.throwIfAborted();
    const valid = credentials.parse(value);
    account(valid);
    const tmp = file + "." + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(valid), { flag: "wx", mode: 0o600 });
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
    current = valid;
    return valid;
  }
  function cancel() {
    session.abort();
    session = new AbortController();
    pending = false;
    current = undefined;
    refreshing = undefined;
    error = null;
  }
  function disconnect() {
    rmSync(file, { force: true });
    cancel();
    changed();
    return true;
  }
  function connect() {
    if (current || pending)
      throw new Error("Disconnect or cancel the previous sign-in first.");
    pending = true;
    error = null;
    changed();
    const signal = AbortSignal.any([
      session.signal,
      AbortSignal.timeout(15 * 60_000),
    ]);
    const active = session;
    return new Promise<{ code: string; url: string }>((resolve, reject) => {
      let notified = false;
      void provider
        .login(
          {
            signal,
            async prompt(p) {
              if (
                p.type === "select" &&
                p.options.some((x) => x.id === "device_code")
              )
                return "device_code";
              throw new Error("Device sign-in unavailable");
            },
            notify(event) {
              if (
                event.type === "device_code" &&
                !signal.aborted &&
                new URL(event.verificationUri).origin ===
                  "https://auth.openai.com"
              ) {
                notified = true;
                resolve({ code: event.userCode, url: event.verificationUri });
              }
            },
          },
          { agentName: "bb Dots" },
        )
        .then((value) => {
          if (!notified) throw new Error("Missing device prompt");
          save(value, signal);
        })
        .catch(() => {
          if (session === active)
            error =
              "ChatGPT sign-in failed or expired. Check device-code access and try again.";
          reject(new Error("Could not start ChatGPT sign-in."));
        })
        .finally(() => {
          if (session === active) {
            pending = false;
            changed();
          }
        });
    });
  }
  async function read() {
    if (!current) throw new Error("Sign in under Settings → Plugins → Dots.");
    const signal = session.signal;
    const old = account(current);
    if (current.expires < Date.now() + 60_000) {
      refreshing ??= provider
        .refresh(current, signal)
        .then((next) => {
          const fresh = account(next);
          if (old.user !== fresh.user || old.account !== fresh.account)
            throw new Error("Account changed");
          const saved = save(next, signal);
          if (error) {
            error = null;
            changed();
          }
          return saved;
        })
        .catch(() => {
          if (!signal.aborted) {
            error =
              "Could not refresh ChatGPT. If this persists, disconnect and sign in again.";
            changed();
          }
          throw new Error("ChatGPT sign-in expired.");
        })
        .finally(() => {
          if (!signal.aborted) refreshing = undefined;
        });
      await refreshing;
    }
    signal.throwIfAborted();
    return { ...old, access: current.access, signal };
  }
  return {
    connect,
    disconnect,
    read,
    dispose: cancel,
    status: (): Status => ({ connected: !!current, waiting: pending, error }),
  };
}
export type Session = Awaited<
  ReturnType<ReturnType<typeof createAuth>["read"]>
>;
