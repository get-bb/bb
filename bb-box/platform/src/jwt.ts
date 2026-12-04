/**
 * JWTs signed with Ed25519 (`alg: EdDSA`), with node:crypto and nothing else.
 */
import { createPublicKey, type KeyObject, sign, verify } from "node:crypto";

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

export const signJwt = (
  claims: Record<string, unknown>,
  key: KeyObject,
  kid: string,
) => {
  const head = `${encode({ alg: "EdDSA", typ: "JWT", kid })}.${encode(claims)}`;
  return `${head}.${sign(null, Buffer.from(head), key).toString("base64url")}`;
};

/**
 * The claims of a token whose signature verifies with the key its `kid` names and that has not
 * expired, or undefined.
 */
export const verifyJwt = (
  token: string,
  keyFor: (kid: string) => KeyObject | undefined,
  now = Date.now() / 1000,
): Record<string, unknown> | undefined => {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  const [head, body, signature] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(head, "base64url").toString());
    if (typeof header !== "object" || header === null) return undefined;
    if (header.alg !== "EdDSA" || typeof header.kid !== "string")
      return undefined;
    const key = keyFor(header.kid);
    if (key === undefined) return undefined;
    const data = Buffer.from(`${head}.${body}`);
    if (!verify(null, data, key, Buffer.from(signature, "base64url")))
      return undefined;
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    if (typeof claims !== "object" || claims === null || Array.isArray(claims))
      return undefined;
    if (!Number.isFinite(claims.exp) || claims.exp <= now) return undefined;
    return claims;
  } catch {
    return undefined;
  }
};

export const publicJwk = (key: KeyObject, kid: string) => ({
  ...createPublicKey(key).export({ format: "jwk" }),
  kid,
  alg: "EdDSA",
  use: "sig",
});
