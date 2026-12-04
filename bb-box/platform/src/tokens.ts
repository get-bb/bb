/**
 * Tokens that act as a person (docs/protocol/2-calls.md, "A token that acts as a person"): a
 * backend asks for one for a member it serves (`POST /bb/token`, live/front.ts), with a label of
 * its own (Do Code gives the thread), and hands it to an agent. With it, the agent calls on the
 * platform's public address as that member, through the app that asked: the API and raw routes
 * only, within the app's reach (callers.ts).
 *
 * The token is a JWT signed by the platform's key, as the others are, and each is also a row of
 * `agent_tokens` in platform.sqlite, so that it can end before its hour is up: when the app that
 * asked revokes its label, when that app is removed, and (checked at every use) when the member
 * is removed. What a token holds open (a raw response, an event connection) is tracked under
 * `token:<jti>` (access.ts) and closed when it ends.
 */
import { Context, Effect, Layer } from "effect";
import { randomBytes } from "node:crypto";
import { Access, tokenSession } from "./access.ts";
import { Apps } from "./apps.ts";
import { Db } from "./db.ts";
import { Keys } from "./keys.ts";
import { Members } from "./members.ts";
import { Settings } from "./settings.ts";

/** A label: what the app says the token is for (Do Code: the thread), up to 200 characters. */
export const labelProblem = (label: unknown) =>
  typeof label !== "string" ||
  label.length === 0 ||
  label.length > 200 ||
  [...label].some((c) => c.charCodeAt(0) < 0x20 || c === "\u007f")
    ? "label must be a string of 1 to 200 characters, with no control character: what the token is for."
    : undefined;

export interface AgentTokensShape {
  /** A new token for `memberId`, asked for by `appId`, labelled; it lives `agentTokenSeconds`. */
  readonly issue: (
    appId: string,
    memberId: string,
    label: string,
  ) => { readonly token: string; readonly expiresAt: number };
  /** Ends every token `appId` has given with this label; answers how many were still holding. */
  readonly revoke: (appId: string, label: string) => number;
}

export class AgentTokens extends Context.Service<
  AgentTokens,
  AgentTokensShape
>()("bb-box/AgentTokens") {
  static readonly layer = Layer.effect(
    AgentTokens,
    Effect.gen(function* () {
      const db = yield* Db;
      const keys = yield* Keys;
      const settings = yield* Settings;
      const members = yield* Members;
      const access = yield* Access;
      const apps = yield* Apps;

      /** Ends these tokens and closes what they hold open. */
      const end = (where: string, ...params: Array<string>) => {
        const now = Date.now();
        const ended = db.all<{ jti: string }>(
          `select jti from agent_tokens where ${where} and ended_at is null and expires_at > ?`,
          ...params,
          now,
        );
        db.run(
          `update agent_tokens set ended_at = ? where ${where} and ended_at is null`,
          now,
          ...params,
        );
        for (const { jti } of ended)
          Effect.runSync(access.endSession(tokenSession(jti)));
        return ended.length;
      };

      // The app that asked is removed: its tokens end with it, even if it is installed again.
      const unlisten = apps.onChange((change) => {
        if (change.kind === "removed") end("app = ?", change.app.id);
      });
      yield* Effect.addFinalizer(() => Effect.sync(unlisten));

      const issue = (appId: string, memberId: string, label: string) => {
        const now = Date.now();
        // Tokens past their time are of no more use, ended or not.
        db.run("delete from agent_tokens where expires_at <= ?", now);
        const iat = Math.floor(now / 1000);
        const exp = iat + settings.agentTokenSeconds;
        const jti = randomBytes(16).toString("hex");
        db.run(
          "insert into agent_tokens (jti, app, member, label, issued_at, expires_at) values (?, ?, ?, ?, ?, ?)",
          jti,
          appId,
          memberId,
          label,
          now,
          exp * 1000,
        );
        const token = keys.sign({
          iss: settings.publicUrl,
          aud: "bb-platform",
          sub: memberId,
          app: appId,
          ws: members.workspace().id,
          via: "agent",
          label,
          jti,
          iat,
          exp,
        });
        return { token, expiresAt: exp };
      };

      return AgentTokens.of({
        issue,
        revoke: (appId, label) => end("app = ? and label = ?", appId, label),
      });
    }),
  );
}
