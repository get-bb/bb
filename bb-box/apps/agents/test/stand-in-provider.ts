/**
 * A model provider of the tests' own, which the backend loads in place of the real ones
 * (`AGENTS_TEST_MODEL_PROVIDERS` in `src/main.ts`). It talks only to a server of the test's own
 * at `AGENTS_TEST_STAND_IN_URL`:
 *
 * - signing in (a subscription) shows a link, takes the code the person pastes back, and
 *   exchanges it for tokens at `POST /token`, as Anthropic's copy-code sign-in does; its errors
 *   carry the endpoint's answer, as pi's providers' do;
 * - a key is taken as it is typed;
 * - each completion is one `POST /complete` with the token or key as a bearer, and the reply is
 *   the text it answers with.
 *
 * `AGENTS_EXTRA_MODELS` adds models to its list, as the real providers' lists are added to.
 */
import {
  parseExtraModels,
  withExtraModels,
} from "@bb-box/agents-builtin-plugins/model-access/extra-models.ts";
import type { Provider } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";

const base = process.env["AGENTS_TEST_STAND_IN_URL"] ?? "";

const tokens = async (body: Record<string, string>) => {
  const response = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `Stand-in token exchange failed (${response.status}): ${text}`,
    );
  }
  const json = JSON.parse(text) as Record<string, unknown>;
  if (
    typeof json["access_token"] !== "string" ||
    typeof json["refresh_token"] !== "string"
  ) {
    throw new Error(
      `Stand-in token exchange response missing fields: ${JSON.stringify(json)}`,
    );
  }
  return {
    type: "oauth" as const,
    access: json["access_token"],
    refresh: json["refresh_token"],
    expires: Date.now() + Number(json["expires_in"] ?? 3600) * 1000,
  };
};

export function providers(): Provider[] {
  const faux = fauxProvider({
    provider: "standin",
    models: [{ id: "big-1", name: "Stand-in Big" }],
    tokensPerSecond: 100_000,
  });
  const reply = async (_context: unknown, options?: { apiKey?: string }) => {
    const response = await fetch(`${base}/complete`, {
      method: "POST",
      headers: { authorization: `Bearer ${options?.apiKey ?? ""}` },
    });
    const text = await response.text();
    return response.ok
      ? fauxAssistantMessage(text)
      : fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: `The stand-in refused the request (${response.status}).`,
        });
  };
  faux.appendResponses(Array.from({ length: 500 }, () => reply as never));
  const provider = {
    ...faux.provider,
    id: "standin",
    name: "Stand-in",
    getModels: () => faux.provider.getModels(),
    auth: {
      apiKey: {
        name: "API key",
        login: async (ask: { prompt(prompt: object): Promise<string> }) => ({
          type: "api_key",
          key: await ask.prompt({ type: "secret", message: "Paste the key" }),
        }),
        resolve: async ({ credential }: { credential?: { key?: string } }) =>
          credential?.key === undefined
            ? undefined
            : { auth: { apiKey: credential.key } },
      },
      oauth: {
        name: "Stand-in Plan",
        isSubscription: true,
        login: async (ask: {
          notify(event: object): void;
          prompt(prompt: object): Promise<string>;
        }) => {
          ask.notify({
            type: "auth_url",
            url: `${base}/authorize`,
            instructions:
              "Complete login in your browser, then copy the code Stand-in shows and paste it here.",
          });
          const code = await ask.prompt({
            type: "manual_code",
            message: "Paste the code Stand-in shows after you sign in:",
            placeholder: "code",
          });
          return tokens({ grant_type: "authorization_code", code });
        },
        refresh: async (credential: { refresh: string }) =>
          tokens({
            grant_type: "refresh_token",
            refresh_token: credential.refresh,
          }),
        toAuth: async (credential: { access: string }) => ({
          apiKey: credential.access,
        }),
      },
    },
  } as unknown as Provider;
  const extra = (process.env["AGENTS_EXTRA_MODELS"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return [withExtraModels(provider, parseExtraModels(extra))];
}
