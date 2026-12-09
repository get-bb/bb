import { randomUUID } from "node:crypto";
import type {
  AuthEvent,
  AuthInteraction,
  AuthPrompt,
  Credential,
} from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import { accountEmail, accountLabel, providerOfAccount } from "./accounts.js";
import { nameOf, signInMethods } from "./providers.js";
import type { SignInStore } from "./store.js";

const SIGN_IN_TTL_MS = 15 * 60_000;
const MAX_SIGN_INS = 4;
export const MAX_WAIT_MS = 25_000;
const REST_MS = 2_000;
const MAX_ERROR_CHARS = 400;

const CHOSEN: Record<string, string> = { anthropic: "copy_code" };

export type SignInKind = "subscription" | "key";

export interface SignInStep {
  id: string;
  rev: number;
  provider: string;
  kind: SignInKind;
  status: "waiting" | "done" | "failed" | "cancelled";
  prompt: {
    id: string;
    type: "text" | "secret" | "select" | "manual_code";
    message: string;
    allowEmpty?: boolean;
    placeholder?: string;
    options?: { id: string; label: string; description?: string }[];
  } | null;
  authUrl: { url: string; instructions?: string } | null;
  deviceCode: {
    userCode: string;
    verificationUri: string;
    expiresAt?: number;
  } | null;
  progress: string | null;
  notes: { message: string; links?: { url: string; label?: string }[] }[];
  error: string | null;
}

interface Running {
  step: SignInStep;
  readonly abort: AbortController;
  answer:
    | { id: string; resolve(value: string): void; reject(error: Error): void }
    | undefined;
  waiting: Set<() => void>;
  ended: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export class SignInError extends Error {
  constructor(
    readonly code: "invalid" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

export function reason(error: unknown): string {
  let text = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error && cause.message !== "") {
    text = cause.message;
  }
  const trace = text.indexOf("; stack=");
  if (trace !== -1) {
    text = text.slice(0, trace);
  }
  text = text.replace(/\s+/gu, " ").trim();
  return text.length > MAX_ERROR_CHARS
    ? `${text.slice(0, MAX_ERROR_CHARS)}…`
    : text;
}

function mayBeBlank(prompt: {
  type: string;
  message: string;
  allowEmpty?: boolean;
}): boolean {
  return (
    prompt.type !== "select" &&
    (prompt.allowEmpty === true ||
      /\b(blank|empty|optional)\b/iu.test(prompt.message))
  );
}

const WEB_WORDING: readonly [RegExp, string][] = [
  [
    /^Complete (?:sign-in|login) in your browser\. If (?:the browser is on another machine|the callback does not complete), paste the final redirect URL here\.$/u,
    "Open the link and sign in. The page you end on may not load: copy its whole address from the address bar and paste it below.",
  ],
  [
    /^Complete login in your browser, then copy the code (.+) shows and paste it here\.$/u,
    "Open the link and sign in, then copy the code $1 shows and paste it below.",
  ],
  [
    /^A browser window should open\. Complete login to finish\.$/u,
    "Open the link and sign in there.",
  ],
  [/^Continue in your browser\.$/u, "Open the link and continue there."],
];

export function forTheWeb(instructions: string): string {
  const said = instructions.trim();
  for (const [pattern, put] of WEB_WORDING) {
    if (pattern.test(said)) {
      return said.replace(pattern, put);
    }
  }
  return instructions;
}

export interface SignInFlows {
  start(
    providerId: string,
    kind: SignInKind,
    account?: string,
    add?: boolean,
  ): Promise<SignInStep>;
  step(
    id: string,
    rev: number | undefined,
    waitMs: number,
  ): Promise<SignInStep>;
  answer(id: string, promptId: string, value: string): Promise<SignInStep>;
  cancel(id: string): SignInStep;
  setKey(
    providerId: string,
    key: string,
    account?: string,
    add?: boolean,
  ): Promise<void>;
  dispose(): void;
}

export interface SignInFlowsArgs {
  providers: () => readonly Provider[];
  store: SignInStore;
  agentName: string;
  now?: () => number;
  single?: (providerId: string) => boolean;
}

export function createSignInFlows(args: SignInFlowsArgs): SignInFlows {
  const now = args.now ?? Date.now;
  const running = new Map<string, Running>();
  const byId = new Map<string, Running>();

  function providerOf(providerId: string): Provider {
    const found = args
      .providers()
      .find((provider) => provider.id === providerId);
    if (found === undefined) {
      throw new SignInError(
        "not_found",
        `There is no model provider "${providerId}" to sign in to.`,
      );
    }
    return found;
  }

  function accountTo(
    providerId: string,
    account: string | undefined,
    add: boolean | undefined,
  ): string {
    if (account !== undefined) {
      if (
        providerOfAccount(account) !== providerId ||
        !args.store.accounts(providerId).some((kept) => kept.id === account)
      ) {
        throw new SignInError(
          "not_found",
          "That account is no longer signed in. Add it again.",
        );
      }
      return account;
    }
    if (add === true && args.single?.(providerId) !== true) {
      return args.store.newAccountId(providerId);
    }
    return args.store.defaultAccount(providerId) ?? providerId;
  }

  function labelFor(providerId: string, credential: Credential): string {
    const email = accountEmail(credential);
    if (email !== undefined) {
      return email;
    }
    const taken = new Set(
      args.store
        .accounts(providerId)
        .map((kept, index) => accountLabel(kept.label, index)),
    );
    let index = 0;
    while (taken.has(accountLabel(undefined, index))) {
      index += 1;
    }
    return accountLabel(undefined, index);
  }

  async function keep(
    providerId: string,
    accountId: string,
    credential: Credential,
  ): Promise<void> {
    const accounts = args.store.accounts(providerId);
    const known = accounts.some((kept) => kept.id === accountId);
    await args.store.put(
      accountId,
      credential,
      known || accounts.length === 0
        ? accountEmail(credential)
        : labelFor(providerId, credential),
    );
  }

  function moved(one: Running): void {
    one.step.rev += 1;
    const waiting = [...one.waiting];
    one.waiting.clear();
    for (const tell of waiting) {
      tell();
    }
  }

  function end(
    one: Running,
    status: SignInStep["status"],
    error?: string,
  ): void {
    if (one.ended) {
      return;
    }
    one.ended = true;
    if (one.timer !== undefined) {
      clearTimeout(one.timer);
    }
    const pending = one.answer;
    one.answer = undefined;
    Object.assign(one.step, {
      status,
      prompt: null,
      authUrl: null,
      deviceCode: null,
      progress: null,
      error: error ?? null,
    });
    moved(one);
    pending?.reject(new Error("Login cancelled"));
    one.abort.abort();
  }

  function interaction(one: Running): AuthInteraction {
    return {
      signal: one.abort.signal,
      prompt: (prompt: AuthPrompt) => {
        if (one.ended || prompt.signal?.aborted === true) {
          return Promise.reject(new Error("Login cancelled"));
        }
        if (prompt.type === "select") {
          const chosen = CHOSEN[one.step.provider];
          if (
            chosen !== undefined &&
            prompt.options.some((option) => option.id === chosen)
          ) {
            return Promise.resolve(chosen);
          }
        }
        const id = randomUUID().slice(0, 8);
        one.answer?.reject(new Error("Login cancelled"));
        one.step.prompt = {
          id,
          type: prompt.type,
          message: prompt.message,
          ...(mayBeBlank(prompt) ? { allowEmpty: true } : {}),
          ...("placeholder" in prompt && prompt.placeholder !== undefined
            ? { placeholder: prompt.placeholder }
            : {}),
          ...(prompt.type === "select"
            ? { options: prompt.options.map((option) => ({ ...option })) }
            : {}),
        };
        return new Promise<string>((resolve, reject) => {
          one.answer = { id, resolve, reject };
          prompt.signal?.addEventListener(
            "abort",
            () => {
              if (one.answer?.id !== id) {
                return;
              }
              one.answer = undefined;
              one.step.prompt = null;
              moved(one);
              reject(new Error("Login cancelled"));
            },
            { once: true },
          );
          moved(one);
        });
      },
      notify: (event: AuthEvent) => {
        if (one.ended) {
          return;
        }
        const { step } = one;
        if (event.type === "auth_url") {
          step.authUrl = {
            url: event.url,
            ...(event.instructions === undefined
              ? {}
              : { instructions: forTheWeb(event.instructions) }),
          };
        } else if (event.type === "device_code") {
          step.deviceCode = {
            userCode: event.userCode,
            verificationUri: event.verificationUri,
            ...(event.expiresInSeconds === undefined
              ? {}
              : { expiresAt: now() + event.expiresInSeconds * 1_000 }),
          };
        } else if (event.type === "progress") {
          step.progress = event.message;
        } else {
          step.notes.push({
            message: event.message,
            ...(event.links === undefined
              ? {}
              : { links: event.links.map((link) => ({ ...link })) }),
          });
        }
        moved(one);
      },
    };
  }

  function settle(one: Running, rev: number, ms: number): Promise<void> {
    if (one.step.rev > rev || one.ended || ms <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        one.waiting.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      one.waiting.add(done);
    });
  }

  async function rest(one: Running, ms: number): Promise<void> {
    const until = Date.now() + ms;
    const { step } = one;
    while (!one.ended && step.prompt === null && step.deviceCode === null) {
      const left = until - Date.now();
      if (left <= 0) {
        return;
      }
      await settle(one, step.rev, left);
    }
  }

  function shown(one: Running): SignInStep {
    return structuredClone(one.step);
  }

  function runningOf(id: string): Running {
    const one = byId.get(id);
    if (one === undefined) {
      throw new SignInError(
        "not_found",
        "That sign-in is no longer under way. Start it again.",
      );
    }
    return one;
  }

  return {
    async start(providerId, kind, account, add) {
      const from = providerOf(providerId);
      const accountId = accountTo(from.id, account, add);
      const method =
        kind === "subscription" ? from.auth.oauth : from.auth.apiKey;
      const login = method?.login?.bind(method) as
        | ((
            interaction: AuthInteraction & { signal: AbortSignal },
            options?: { agentName?: string; getDeviceId?: () => string },
          ) => Promise<Credential>)
        | undefined;
      if (
        login === undefined ||
        !signInMethods(from).some((entry) => entry.kind === kind)
      ) {
        throw new SignInError(
          "invalid",
          `${nameOf(from)} cannot be signed in to that way.`,
        );
      }
      const before = running.get(from.id);
      if (before !== undefined) {
        end(before, "cancelled");
      }
      if (
        [...running.values()].filter((other) => !other.ended).length >=
        MAX_SIGN_INS
      ) {
        throw new SignInError(
          "conflict",
          "Too many sign-ins are under way. Finish or cancel one first.",
        );
      }
      const one: Running = {
        step: {
          id: randomUUID(),
          rev: 0,
          provider: from.id,
          kind,
          status: "waiting",
          prompt: null,
          authUrl: null,
          deviceCode: null,
          progress: null,
          notes: [],
          error: null,
        },
        abort: new AbortController(),
        answer: undefined,
        waiting: new Set(),
        ended: false,
        timer: undefined,
      };
      for (const [id, other] of byId) {
        if (other.ended && other !== before) {
          byId.delete(id);
        }
      }
      running.set(from.id, one);
      byId.set(one.step.id, one);
      one.timer = setTimeout(() => {
        end(
          one,
          "failed",
          "The sign-in was not finished in time. Start it again.",
        );
      }, SIGN_IN_TTL_MS);
      one.timer.unref();
      const deviceId = args.store.deviceId();
      void login(
        { ...interaction(one), signal: one.abort.signal },
        { agentName: args.agentName, getDeviceId: () => deviceId },
      )
        .then(async (credential) => {
          if (one.ended) {
            return;
          }
          await keep(from.id, accountId, credential);
          end(one, "done");
        })
        .catch((error: unknown) => {
          end(one, "failed", reason(error));
        });
      await rest(one, REST_MS);
      return shown(one);
    },

    async step(id, rev, waitMs) {
      const one = runningOf(id);
      if (rev !== undefined) {
        await settle(one, rev, Math.min(Math.max(waitMs, 0), MAX_WAIT_MS));
      }
      return shown(one);
    },

    async answer(id, promptId, value) {
      const one = runningOf(id);
      const pending = one.answer;
      if (one.ended || pending === undefined || pending.id !== promptId) {
        throw new SignInError(
          "conflict",
          "That question is no longer being asked. Look at the sign-in again.",
        );
      }
      const prompt = one.step.prompt;
      const said = prompt?.type === "secret" ? value : value.trim();
      if (said.trim() === "" && prompt?.allowEmpty !== true) {
        throw new SignInError("invalid", "An answer is needed.");
      }
      one.answer = undefined;
      one.step.prompt = null;
      const rev = one.step.rev;
      moved(one);
      pending.resolve(said.trim() === "" ? "" : said);
      await settle(one, rev + 1, REST_MS);
      await rest(one, REST_MS);
      return shown(one);
    },

    cancel(id) {
      const one = runningOf(id);
      end(one, "cancelled");
      return shown(one);
    },

    async setKey(providerId, key, account, add) {
      const from = providerOf(providerId);
      const accountId = accountTo(from.id, account, add);
      if (!signInMethods(from).some((entry) => entry.kind === "key")) {
        throw new SignInError(
          "invalid",
          `${nameOf(from)} cannot be signed in to with a key.`,
        );
      }
      const trimmed = key.trim();
      if (trimmed === "") {
        throw new SignInError("invalid", "A key is needed.");
      }
      const before = running.get(from.id);
      if (before !== undefined) {
        end(before, "cancelled");
      }
      await keep(from.id, accountId, { type: "api_key", key: trimmed });
    },

    dispose() {
      for (const one of running.values()) {
        end(one, "cancelled");
      }
    },
  };
}
