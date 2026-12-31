import { open } from "node:fs/promises";
import { Readable } from "node:stream";

export async function hostArtifactFileResponse(args: {
  path: string;
  byteLength: number;
  headers: Record<string, string>;
}): Promise<Response | null> {
  const file = await open(args.path).catch(() => null);
  if (file === null) return null;
  const stats = await file.stat().catch(() => null);
  if (stats === null || !stats.isFile() || stats.size !== args.byteLength) {
    await file.close();
    return null;
  }
  const body = Readable.toWeb(
    file.createReadStream(),
  ) as ReadableStream<Uint8Array>;
  return new Response(body, {
    status: 200,
    headers: { ...args.headers, "content-length": String(args.byteLength) },
  });
}
