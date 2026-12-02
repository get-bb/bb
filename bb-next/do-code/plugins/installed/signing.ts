/**
 * Signing for a catalog of plugins. Whoever keeps a catalog signs each entry (the plugin's id
 * and the hash of its bundle) with an Ed25519 key, and a deployment that is given the public
 * key offers only what carries a good signature. The hash already ties an entry to one exact
 * bundle; the signature says who vouched for it, so a catalog that is served from somewhere
 * else, or changed on the way, offers nothing.
 */

const decode = (text: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"))
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** What is signed for one entry: its id and the hash of its bundle, and nothing else. */
export const signedText = (id: string, hash: string): string => `do-code plugin\n${id}\n${hash}`

/** Whether `signature` (base64) is the key's over this entry. Anything malformed is a no. */
export async function verifyEntry(
  publicKey: string,
  id: string,
  hash: string,
  signature: unknown,
): Promise<boolean> {
  if (typeof signature !== "string" || signature === "") return false
  try {
    const key = await crypto.subtle.importKey("raw", decode(publicKey.trim()), "Ed25519", false, [
      "verify",
    ])
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      decode(signature),
      new TextEncoder().encode(signedText(id, hash)),
    )
  } catch {
    return false
  }
}
