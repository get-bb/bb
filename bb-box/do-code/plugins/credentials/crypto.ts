/**
 * How a stored value is kept: AES-GCM under a key derived from the deployment's own secret and
 * the store's salt. Only WebCrypto is used.
 *
 * What is kept for a value is its ciphertext and the nonce it was sealed with. A nonce is made
 * fresh for every write, so the same value sealed twice is two different ciphertexts, and
 * nothing can be told from one stored value about another.
 */

/** A value as it is stored. Both parts are base64. */
export type Sealed = { nonce: string; ciphertext: string };

/** A store's key. Named here because neither host's types name WebCrypto's the same way. */
export type StoreKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const INFO = new TextEncoder().encode("do-code credentials v1");
const NONCE_BYTES = 12;
const SALT_BYTES = 16;

const encode = (bytes: Uint8Array): string => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const decode = (text: string): Uint8Array<ArrayBuffer> => {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at++) bytes[at] = raw.charCodeAt(at);
  return bytes;
};

/** A salt for a new store, base64. It is not secret: it makes each store's key its own. */
export const newSalt = (): string =>
  encode(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));

/** The key of one store: HKDF over the deployment's secret, salted with the store's salt. */
export async function storeKey(
  secret: string,
  salt: string,
): Promise<StoreKey> {
  if (secret === "")
    throw new Error("The deployment has no secret to keep credentials under");
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: decode(salt), info: INFO },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Seal a value. `bound` is what the value belongs to (its item's id and name): it is not kept
 * secret, but a ciphertext moved to another item no longer opens.
 */
export async function seal(
  key: StoreKey,
  value: string,
  bound: string,
): Promise<Sealed> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: new TextEncoder().encode(bound),
    },
    key,
    new TextEncoder().encode(value),
  );
  return {
    nonce: encode(nonce),
    ciphertext: encode(new Uint8Array(ciphertext)),
  };
}

/** The value that was sealed. Throws when the key, the nonce or what it was bound to differ. */
export async function open(
  key: StoreKey,
  sealed: Sealed,
  bound: string,
): Promise<string> {
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: decode(sealed.nonce),
      additionalData: new TextEncoder().encode(bound),
    },
    key,
    decode(sealed.ciphertext),
  );
  return new TextDecoder().decode(plain);
}

/** A short name for a text that says nothing of it: for telling whether a file has changed. */
export async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return encode(new Uint8Array(hash)).slice(0, 22);
}
