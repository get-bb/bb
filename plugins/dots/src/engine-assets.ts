import { createHash } from "node:crypto";
import { version } from "./orbit";

const base =
  "https://chatgpt.com/_orbit-renderer/assets/orbit-character-" +
  version +
  "/runtime/";
export const resources = {
  module: [
    "single-thread/orbit-characters.mjs",
    213353,
    "7b87f64836c1acbafabb9251e86c8f3e135cf64d4250766fda338af6f9fc3f09",
  ],
  wasm: [
    "single-thread/orbit-characters.wasm",
    6505943,
    "32cb8eb01c0f7d2786e0169a116e212cb6d657141a1cfa7cd7d125ae6c2c1a3f",
  ],
  data: [
    "orbit-characters.data",
    1826737,
    "788d0a82d45c53fb2f5e020fcac0f5dc0b3c619e553a1a25d4ee42d273fd2ddb",
  ],
} as const;

export async function engineAsset(
  resource: keyof typeof resources,
  signal: AbortSignal,
) {
  const [file, size, digest] = resources[resource];
  const response = await fetch(base + file, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!response.ok || !response.body)
    throw new Error("Orbit resource unavailable");
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > size) {
      await reader.cancel();
      throw new Error("Unexpected Orbit resource size");
    }
    bytes.set(value, length);
    length += value.length;
  }
  if (
    length !== size ||
    createHash("sha256").update(bytes).digest("hex") !== digest
  )
    throw new Error("Unexpected Orbit resource");
  return bytes;
}
