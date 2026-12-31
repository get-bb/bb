import { GrokBotError } from "./errors";

const maxBytes = 20 * 1024 * 1024;
const raster = /^image\/(?:png|jpeg|gif|webp|avif)$/;
const hosts =
  /(?:^|\.)(?:amazonaws\.com|cloudfront\.net|cursor\.sh|cursor\.com|r2\.cloudflarestorage\.com|storage\.googleapis\.com|blob\.core\.windows\.net)$/;

export async function download(
  address: string,
  request: typeof fetch,
  signal: AbortSignal,
) {
  const url = new URL(address);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !hosts.test(url.hostname)
  )
    throw new GrokBotError("This file is stored somewhere bb does not open.");
  const response = await request(url.href, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length")) > maxBytes
  ) {
    await response.body?.cancel();
    throw new GrokBotError("File unavailable.");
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
      throw new GrokBotError("File too large.");
    }
    chunks.push(value);
  }
  signal.throwIfAborted();
  const type = (response.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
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
