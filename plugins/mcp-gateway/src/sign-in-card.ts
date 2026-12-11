import type { PluginUi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { SignInNeed } from "./oauth/errors.js";
import { SIGN_IN_RENDERER_ID } from "./renderer-ids.js";
import { addressLabel } from "./settings-text.js";

const LABEL_MAX_LENGTH = 80;
const CLOSE_AFTER_MS = 10_000;

export const signInCardPayloadSchema = z.strictObject({
  connectionId: z.string(),
  name: z.string(),
  address: z.string(),
  reason: z.string().nullable(),
  need: z.enum(["sign_in", "more_access"]),
});
export type SignInCardPayload = z.infer<typeof signInCardPayloadSchema>;

export const signInCardAnswerSchema = z.strictObject({
  signedIn: z.literal(true),
});

export type SignInOutcome = "signed_in" | "declined";

export interface SignInPrompt {
  ask(input: {
    threadId: string;
    connectionId: string;
    reason: string | null;
    need?: SignInNeed;
    signal?: AbortSignal;
  }): Promise<SignInOutcome>;
}

export interface SignInPromptDependencies {
  ui: Pick<PluginUi, "requestInput">;
  connection(id: string): { id: string; name: string; url: string } | null;
  isSignedIn(connectionId: string): boolean;
  onSignedIn?(listener: (connectionId: string) => void): () => void;
  timeoutMs: number;
  closeAfterMs?: number;
}

function clamp(text: string): string {
  return text.length <= LABEL_MAX_LENGTH
    ? text
    : `${text.slice(0, LABEL_MAX_LENGTH - 1)}…`;
}

function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
  });
}

export function createSignInPrompt(
  deps: SignInPromptDependencies,
): SignInPrompt {
  const open = new Map<string, Promise<SignInOutcome>>();

  const show = async (
    threadId: string,
    connectionId: string,
    reason: string | null,
    need: SignInNeed,
  ): Promise<SignInOutcome> => {
    const connection = deps.connection(connectionId);
    if (connection === null) return "declined";
    const payload: SignInCardPayload = {
      connectionId,
      name: connection.name,
      address: addressLabel(connection.url),
      reason,
      need,
    };
    const close = new AbortController();
    let signedInElsewhere: () => void = () => undefined;
    const elsewhere = new Promise<"signed_in">((resolve) => {
      signedInElsewhere = () => resolve("signed_in");
    });
    const stop =
      deps.onSignedIn?.((signedIn) => {
        if (signedIn !== connectionId || !deps.isSignedIn(connectionId)) return;
        signedInElsewhere();
        setTimeout(() => close.abort(), deps.closeAfterMs ?? CLOSE_AFTER_MS);
      }) ?? (() => undefined);
    if (deps.isSignedIn(connectionId)) {
      stop();
      return "signed_in";
    }
    const answered = deps.ui
      .requestInput(
        {
          threadId,
          rendererId: SIGN_IN_RENDERER_ID,
          title: clamp(`Sign in to ${connection.name}`),
          payload,
          timeoutMs: deps.timeoutMs,
          presentation: {
            label: {
              pending: clamp(`Waiting for a sign-in to ${connection.name}`),
              completed: clamp(`Signed in to ${connection.name}`),
            },
          },
          describeSubmission: () => ({
            title: clamp(`Signed in to ${connection.name}`),
          }),
        },
        { signal: close.signal },
      )
      .finally(stop);
    answered.catch(() => undefined);
    const result = await Promise.race([answered, elsewhere]);
    if (result === "signed_in") return "signed_in";
    if (result.outcome === "cancelled") return "declined";
    if (!signInCardAnswerSchema.safeParse(result.value).success)
      return "declined";
    return deps.isSignedIn(connectionId) ? "signed_in" : "declined";
  };

  return {
    async ask({ threadId, connectionId, reason, need = "sign_in", signal }) {
      if (deps.isSignedIn(connectionId)) return "signed_in";
      const key = `${threadId}\u0000${connectionId}`;
      let shared = open.get(key);
      if (shared === undefined) {
        shared = show(threadId, connectionId, reason, need).finally(() => {
          open.delete(key);
        });
        open.set(key, shared);
      }
      return signal === undefined
        ? shared
        : Promise.race([shared, whenAborted(signal)]);
    },
  };
}
