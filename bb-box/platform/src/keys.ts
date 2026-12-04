/**
 * The platform's Ed25519 signing key: made on first start, kept in `signing-key.json` in the
 * data directory, its public half served at `GET /.well-known/jwks.json`. It signs frame tokens
 * and caller tokens (docs/protocol/2-calls.md).
 */
import { Context, Effect, Layer } from "effect";
import {
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CannotStart } from "./errors.ts";
import { privateFiles } from "./files.ts";
import { publicJwk, signJwt, verifyJwt } from "./jwt.ts";
import { Settings } from "./settings.ts";

export interface KeysShape {
  readonly sign: (claims: Record<string, unknown>) => string;
  /** The claims, if this platform signed the token and it has not expired. */
  readonly verify: (token: string) => Record<string, unknown> | undefined;
  /** Whether this platform signed the token, expired or not. */
  readonly signedHere: (token: string) => boolean;
  readonly jwks: { readonly keys: ReadonlyArray<Record<string, unknown>> };
}

export class Keys extends Context.Service<Keys, KeysShape>()("bb-box/Keys") {
  static readonly layer = Layer.effect(
    Keys,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const { key, kid } = yield* Effect.sync(() =>
        readOrMake(join(settings.dataDir, "signing-key.json")),
      );
      const jwks = { keys: [publicJwk(key, kid)] };
      return Keys.of({
        sign: (claims) => signJwt(claims, key, kid),
        verify: (token) =>
          verifyJwt(token, (id) => (id === kid ? key : undefined)),
        signedHere: (token) =>
          verifyJwt(
            token,
            (id) => (id === kid ? key : undefined),
            -Infinity,
          ) !== undefined,
        jwks,
      });
    }),
  );
}

const readOrMake = (file: string): { key: KeyObject; kid: string } => {
  let stored: { kid: string; jwk: Record<string, unknown> };
  try {
    stored = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new CannotStart(
        `${file} cannot be read as a signing key. Move it away to make a new one.`,
      );
    }
    const { privateKey } = generateKeyPairSync("ed25519");
    stored = {
      kid: randomBytes(8).toString("hex"),
      jwk: privateKey.export({ format: "jwk" }),
    };
    writeFileSync(file, JSON.stringify(stored), { mode: 0o600, flag: "wx" });
  }
  privateFiles(file);
  return {
    key: createPrivateKey({ key: stored.jwk as never, format: "jwk" }),
    kid: stored.kid,
  };
};
