import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const KEY_FILE = "master.key";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = "v1";

export interface SecretBox {
  seal(plain: string, purpose: string): string;

  open(sealed: string, purpose: string): string | null;

  deriveKey(label: string): Buffer;
}

export function createSecretBox(masterKey: Buffer): SecretBox {
  if (masterKey.length !== KEY_BYTES) {
    throw new Error(`master key must be ${KEY_BYTES} bytes`);
  }
  const deriveKey = (label: string): Buffer =>
    Buffer.from(
      hkdfSync("sha256", masterKey, Buffer.alloc(0), label, KEY_BYTES),
    );
  const sealingKey = deriveKey("bb-mcp-gateway/seal");
  return {
    deriveKey,
    seal(plain, purpose) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", sealingKey, iv);
      cipher.setAAD(Buffer.from(purpose, "utf8"));
      const body = Buffer.concat([
        cipher.update(plain, "utf8"),
        cipher.final(),
      ]);
      return [
        VERSION,
        iv.toString("base64url"),
        body.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
      ].join(".");
    },
    open(sealed, purpose) {
      const parts = sealed.split(".");
      if (parts.length !== 4 || parts[0] !== VERSION) return null;
      const [, iv, body, tag] = parts;
      if (iv === undefined || body === undefined || tag === undefined) {
        return null;
      }
      const authTag = Buffer.from(tag, "base64url");
      if (authTag.length !== TAG_BYTES) return null;
      try {
        const decipher = createDecipheriv(
          "aes-256-gcm",
          sealingKey,
          Buffer.from(iv, "base64url"),
          { authTagLength: TAG_BYTES },
        );
        decipher.setAAD(Buffer.from(purpose, "utf8"));
        decipher.setAuthTag(authTag);
        return Buffer.concat([
          decipher.update(Buffer.from(body, "base64url")),
          decipher.final(),
        ]).toString("utf8");
      } catch {
        return null;
      }
    },
  };
}

export function loadSecretBox(directory: string): SecretBox {
  const path = join(directory, KEY_FILE);
  if (!existsSync(path)) {
    writeFileSync(path, randomBytes(KEY_BYTES), { mode: 0o600, flag: "wx" });
  }
  chmodSync(path, 0o600);
  return createSecretBox(readFileSync(path));
}
