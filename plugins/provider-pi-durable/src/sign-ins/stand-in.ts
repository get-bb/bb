import { randomUUID } from "node:crypto";
import type {
  ApiKeyAuth,
  Model,
  OAuthAuth,
  OAuthCredential,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { createProvider, type Provider } from "@earendil-works/pi-ai/models";

export const STAND_IN_PROVIDER = "stand-in";
export const STAND_IN_DEVICE_PROVIDER = "stand-in-device";
export const STAND_IN_ENV = "BB_SERVER_AGENT_STAND_IN";

interface TokenAnswer {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

async function post(
  url: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const parsed = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  return { status: response.status, body: parsed };
}

function credentialFrom(answer: Record<string, unknown>): OAuthCredential {
  const tokens = answer as unknown as TokenAnswer;
  return {
    type: "oauth",
    access: tokens.access_token,
    refresh: tokens.refresh_token,
    expires: Date.now() + tokens.expires_in * 1_000,
  };
}

function refused(what: string, answer: { status: number; body: unknown }) {
  const said = (answer.body as { error?: unknown } | null)?.error;
  return new Error(
    `${what} was refused (${answer.status}${typeof said === "string" ? `: ${said}` : ""})`,
  );
}

function refresher(base: string): OAuthAuth["refresh"] {
  return async (credential, signal) => {
    const answer = await post(
      `${base}/oauth/token`,
      { grant_type: "refresh_token", refresh_token: credential.refresh },
      signal,
    );
    if (answer.status !== 200) {
      throw refused("The token exchange", answer);
    }
    return credentialFrom(answer.body);
  };
}

function pastedCodeOAuth(base: string): OAuthAuth {
  return {
    name: "Stand-in subscription",
    isSubscription: true,
    login: async (interaction) => {
      const state = randomUUID();
      interaction.notify({
        type: "auth_url",
        url: `${base}/oauth/authorize?state=${state}`,
        instructions:
          "Complete login in your browser, then copy the code Stand-in shows and paste it here.",
      });
      const code = await interaction.prompt({
        type: "manual_code",
        message: "Paste the code",
        signal: interaction.signal,
      });
      const answer = await post(
        `${base}/oauth/token`,
        { grant_type: "authorization_code", code: code.trim(), state },
        interaction.signal,
      );
      if (answer.status !== 200) {
        throw refused("The code", answer);
      }
      return credentialFrom(answer.body);
    },
    refresh: refresher(base),
    toAuth: async (credential) => ({ apiKey: credential.access }),
  };
}

function deviceCodeOAuth(base: string): OAuthAuth {
  return {
    name: "Stand-in device sign-in",
    isSubscription: true,
    login: async (interaction) => {
      const started = await post(
        `${base}/oauth/device/code`,
        {},
        interaction.signal,
      );
      if (started.status !== 200) {
        throw refused("The device sign-in", started);
      }
      const device = started.body as {
        device_code: string;
        user_code: string;
        verification_uri: string;
        interval: number;
        expires_in: number;
      };
      interaction.notify({
        type: "device_code",
        userCode: device.user_code,
        verificationUri: device.verification_uri,
        intervalSeconds: device.interval,
        expiresInSeconds: device.expires_in,
      });
      for (;;) {
        await new Promise<void>((done, fail) => {
          const timer = setTimeout(done, device.interval * 1_000);
          interaction.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              fail(new Error("Login cancelled"));
            },
            { once: true },
          );
        });
        const answer = await post(
          `${base}/oauth/device/token`,
          { device_code: device.device_code },
          interaction.signal,
        );
        if (answer.status === 200) {
          return credentialFrom(answer.body);
        }
        if (answer.status !== 428) {
          throw refused("The device sign-in", answer);
        }
      }
    },
    refresh: refresher(base),
    toAuth: async (credential) => ({ apiKey: credential.access }),
  };
}

function keyAuth(): ApiKeyAuth {
  return {
    name: "Stand-in API key",
    login: async (interaction) => {
      const key = await interaction.prompt({
        type: "secret",
        message: "Enter Stand-in API key",
      });
      return { type: "api_key", key };
    },
    resolve: async ({ credential }) =>
      credential?.key === undefined || credential.key === ""
        ? undefined
        : { auth: { apiKey: credential.key }, source: "stored credential" },
  };
}

function model(
  provider: string,
  base: string,
  id: string,
  name: string,
  reasoning: boolean,
  contextWindow: number,
): Model<"anthropic-messages"> {
  return {
    id,
    name,
    api: "anthropic-messages",
    provider,
    baseUrl: `${base}/anthropic`,
    reasoning,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: 8_192,
    type: "chat",
  } as Model<"anthropic-messages">;
}

export function standInProviders(base: string): Provider[] {
  const url = base.replace(/\/+$/u, "");
  return [
    createProvider({
      id: STAND_IN_PROVIDER,
      name: "Stand-in",
      baseUrl: `${url}/anthropic`,
      auth: { apiKey: keyAuth(), oauth: pastedCodeOAuth(url) },
      models: [
        model(
          STAND_IN_PROVIDER,
          url,
          "standin-large",
          "Stand-in Large",
          true,
          1_000_000,
        ),
        model(
          STAND_IN_PROVIDER,
          url,
          "standin-small",
          "Stand-in Small",
          false,
          200_000,
        ),
      ],
      api: anthropicMessagesApi(),
    }),
    createProvider({
      id: STAND_IN_DEVICE_PROVIDER,
      name: "Stand-in Device",
      baseUrl: `${url}/anthropic`,
      auth: { oauth: deviceCodeOAuth(url) },
      models: [
        model(
          STAND_IN_DEVICE_PROVIDER,
          url,
          "standin-device-1",
          "Stand-in Device 1",
          false,
          128_000,
        ),
      ],
      api: anthropicMessagesApi(),
    }),
  ];
}
