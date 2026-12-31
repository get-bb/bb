import { z } from "zod";
import { fileId, type Attachments } from "../contract";

const hint = z.string().trim().min(1).max(255).nullish().catch(null);
const file = z.object({
  type: z.literal("file"),
  file_id: fileId,
  file: z.object({ name: hint, mime_type: hint }).nullish().catch(null),
});
const raster = /^image\/(?:png|jpeg|gif|webp|avif)$/;
function mime(value: string) {
  return value.split(";")[0].trim().toLowerCase();
}
export function fileDetails(input: unknown): Attachments["files"] {
  const result = file.safeParse(input);
  if (!result.success) return [];
  const { file_id, file: info } = result.data;
  return [
    {
      id: file_id,
      name: info?.name ?? "Attachment",
      preview: !info?.mime_type || raster.test(mime(info.mime_type)),
    },
  ];
}

export const location = z.object({
  id: fileId,
  mime_type: z.string(),
  download_url: z.string().min(1),
});
const maxBytes = 20 * 1024 * 1024;

export async function download(
  info: z.infer<typeof location>,
  authenticated: (path: string) => Promise<Response>,
  request: typeof fetch,
  signal: AbortSignal,
) {
  const url = new URL(info.download_url, "https://chatgpt.com/backend-api/");
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    throw new Error("Invalid file URL");
  let response: Response;
  if (url.hostname === "chatgpt.com") {
    const path = url.pathname.replace(
      /^\/(?:backend-api\/|__codex-api\/)?/,
      "",
    );
    if (
      !/^estuary\/(?:content\/?|decryption_proxy|public_content\/enc\/[a-zA-Z0-9_-]+)$/.test(
        path,
      )
    )
      throw new Error("Invalid file path");
    response = await authenticated(path + url.search);
  } else {
    if (
      !/\.(?:oaiusercontent\.com|blob\.core\.windows\.net)$/.test(url.hostname)
    )
      throw new Error("Invalid storage host");
    response = await request(url.href, {
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
  }
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length")) > maxBytes
  ) {
    await response.body?.cancel();
    throw new Error("File unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("File too large");
    }
    chunks.push(value);
  }
  signal.throwIfAborted();
  const type = mime(info.mime_type);
  const inline = raster.test(type);
  return new Response(Buffer.concat(chunks), {
    headers: {
      "Content-Type": inline ? type : "application/octet-stream",
      "Content-Disposition": inline ? "inline" : "attachment",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, no-store",
    },
  });
}
