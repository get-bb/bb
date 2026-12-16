import * as v from "valibot";
import { canonical } from "./canonical.js";

const id = v.pipe(v.string(), v.nonEmpty());
export const machineRequest = v.strictObject({
  signature: id,
  ownerId: id,
  pluginId: id,
  args: v.array(v.unknown()),
});

export function machineMethod(id: string, member: string) {
  return "service/" + id + "/" + member;
}

export async function machineSignature(manifest: unknown) {
  const data = new TextEncoder().encode(canonical(manifest));
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
