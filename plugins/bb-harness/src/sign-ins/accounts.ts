import type { Api, Credential, Model } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";

export const ACCOUNT_SEPARATOR = "#";

export function accountIdFor(providerId: string, suffix: string): string {
  return `${providerId}${ACCOUNT_SEPARATOR}${suffix}`;
}

export function providerOfAccount(accountId: string): string {
  const at = accountId.indexOf(ACCOUNT_SEPARATOR);
  return at < 0 ? accountId : accountId.slice(0, at);
}

export function accountOptionId(providerId: string): string {
  return `account:${providerId}`;
}

export function accountLabel(label: string | undefined, index: number): string {
  return label ?? `Account ${index + 1}`;
}

function withProvider<M extends { provider: string }>(
  model: M,
  provider: string,
): M {
  return model.provider === provider ? model : { ...model, provider };
}

export function accountProvider(
  base: Provider,
  accountId: string,
  name: string,
): Provider {
  const asAccount = <M extends { provider: string }>(model: M): M =>
    withProvider(model, accountId);
  const asBase = <M extends { provider: string }>(model: M): M =>
    withProvider(model, base.id);
  const getAllModels = base.getAllModels?.bind(base);
  const refreshModels = base.refreshModels?.bind(base);
  const filterModels = base.filterModels?.bind(base);
  return {
    id: accountId,
    name,
    ...(base.baseUrl === undefined ? {} : { baseUrl: base.baseUrl }),
    ...(base.headers === undefined ? {} : { headers: base.headers }),
    auth: base.auth,
    getModels: () => base.getModels().map(asAccount),
    ...(getAllModels === undefined
      ? {}
      : { getAllModels: () => getAllModels().map(asAccount) }),
    ...(refreshModels === undefined ? {} : { refreshModels }),
    ...(base.refreshModelsAuth === undefined
      ? {}
      : { refreshModelsAuth: base.refreshModelsAuth }),
    ...(filterModels === undefined
      ? {}
      : {
          filterModels: (models: readonly Model<Api>[], credential) =>
            filterModels(models.map(asBase), credential).map(asAccount),
        }),
    stream: ((model, context, options) =>
      base.stream(asBase(model), context, options)) as Provider["stream"],
    streamSimple: (model, context, options) =>
      base.streamSimple(asBase(model), context, options),
  };
}

function jwtClaims(token: string): Record<string, unknown> | undefined {
  const parts = token.split(".");
  const payload = parts[1];
  if (parts.length !== 3 || payload === undefined) {
    return undefined;
  }
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    return typeof claims === "object" && claims !== null
      ? (claims as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function chatgptAccountIdOf(token: string): string | undefined {
  const auth = jwtClaims(token)?.["https://api.openai.com/auth"];
  const accountId =
    typeof auth === "object" && auth !== null && "chatgpt_account_id" in auth
      ? auth.chatgpt_account_id
      : undefined;
  return typeof accountId === "string" && accountId !== ""
    ? accountId
    : undefined;
}

function emailIn(value: unknown): string | undefined {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+$/u.test(value)
    ? value
    : undefined;
}

export function accountEmail(credential: Credential): string | undefined {
  if (credential.type !== "oauth") {
    return undefined;
  }
  const fields = credential as unknown as Record<string, unknown>;
  const direct = emailIn(fields.email);
  if (direct !== undefined) {
    return direct;
  }
  const claims = jwtClaims(credential.access);
  if (claims === undefined) {
    return undefined;
  }
  const profile = claims["https://api.openai.com/profile"];
  return (
    emailIn(claims.email) ??
    (typeof profile === "object" && profile !== null
      ? emailIn((profile as Record<string, unknown>).email)
      : undefined)
  );
}
