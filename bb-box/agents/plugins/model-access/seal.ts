/**
 * Keeping a credential so that the database holding it does not have it: AES-GCM under a key
 * derived (HKDF, SHA-256) from the deployment's auth secret and the holder it is kept for. What
 * is sealed for one holder does not open for another, and nothing opens without the secret.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const VERSION = "v1";

const base64 = (bytes: Uint8Array): string => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const bytesOf = (text: string): Uint8Array<ArrayBuffer> => {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at++) bytes[at] = raw.charCodeAt(at);
  return bytes;
};

async function keyFor(secret: string, holder: string) {
  if (secret === "")
    throw new Error(
      "The deployment has no auth secret to keep sign-ins under.",
    );
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("agents.model-access"),
      info: encoder.encode(holder),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Seal a value for one holder. A fresh nonce each time, so the same value never reads the same. */
export async function seal(
  secret: string,
  holder: string,
  value: unknown,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await keyFor(secret, holder),
    encoder.encode(JSON.stringify(value)),
  );
  return `${VERSION}.${base64(iv)}.${base64(new Uint8Array(sealed))}`;
}

/** Open what `seal` made for this holder. Throws if it was changed, or sealed for another. */
export async function open<T>(
  secret: string,
  holder: string,
  sealed: string,
): Promise<T> {
  const [version, iv, body] = sealed.split(".");
  if (version !== VERSION || iv === undefined || body === undefined) {
    throw new Error("That is not a sealed sign-in.");
  }
  try {
    const opened = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytesOf(iv) },
      await keyFor(secret, holder),
      bytesOf(body),
    );
    return JSON.parse(decoder.decode(opened)) as T;
  } catch {
    throw new Error(
      "A kept sign-in could not be opened: the deployment's auth secret has changed.",
    );
  }
}
