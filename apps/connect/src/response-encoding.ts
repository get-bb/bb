export function rebuiltResponse(
  body: BodyInit | null,
  source: Response,
): Response {
  return new Response(body, {
    status: source.status,
    statusText: source.statusText,
    headers: source.headers,
    encodeBody: "manual",
  });
}

export function relayedResponse(
  body: ReadableStream<Uint8Array>,
  status: number,
  headerPairs: HeadersInit,
  method: string,
): Response {
  const headers = new Headers(headerPairs);
  if (
    method === "GET" &&
    (status === 200 || status === 206) &&
    headers.get("accept-ranges")?.toLowerCase() === "bytes" &&
    !headers.has("content-encoding")
  ) {
    const raw = headers.get("content-length");
    const length = Number(raw);
    if (
      raw !== null &&
      /^\d+$/.test(raw) &&
      Number.isSafeInteger(length) &&
      length > 0
    ) {
      body = body.pipeThrough(new FixedLengthStream(length));
    }
  }
  return new Response(body, { status, headers, encodeBody: "manual" });
}
