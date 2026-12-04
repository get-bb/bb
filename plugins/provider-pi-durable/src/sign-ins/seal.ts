import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
export const KEY_BYTES = 32;

export function seal(key: Buffer, name: string, value: unknown): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(name, "utf8"));
  const body = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return `${VERSION}.${nonce.toString("base64")}.${body.toString("base64")}`;
}

export function open<T>(key: Buffer, name: string, sealed: string): T {
  const [version, nonceText, bodyText] = sealed.split(".");
  if (
    version !== VERSION ||
    nonceText === undefined ||
    bodyText === undefined
  ) {
    throw new Error("That is not a sealed sign-in");
  }
  const body = Buffer.from(bodyText, "base64");
  if (body.length < TAG_BYTES) {
    throw new Error("That is not a sealed sign-in");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(nonceText, "base64"),
  );
  decipher.setAAD(Buffer.from(name, "utf8"));
  decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
  const opened = Buffer.concat([
    decipher.update(body.subarray(0, body.length - TAG_BYTES)),
    decipher.final(),
  ]);
  return JSON.parse(opened.toString("utf8")) as T;
}
