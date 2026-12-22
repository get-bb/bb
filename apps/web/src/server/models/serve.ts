import { z } from "zod";
import { piVersion } from "@bb/model-catalog";
import { edits } from "./extra-models";
import { latestCatalog } from "./upstream";

const pointer = "v1/current.json";
const stateSchema = z.object({
  nextCheck: z.number(),
  config: z.string(),
  current: z.object({ version: piVersion, key: z.string() }).optional(),
});
type State = z.infer<typeof stateSchema>;
const config = JSON.stringify(edits);
const retryMs = 60_000;
const intervalMs = 15 * 60_000;

async function refresh(
  bucket: R2Bucket,
  state: State,
  etag: string | undefined,
  load: typeof latestCatalog,
) {
  const lease = await bucket.put(
    pointer,
    JSON.stringify({
      ...state,
      nextCheck: Date.now() + retryMs,
      nonce: crypto.randomUUID(),
    }),
    { onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" } },
  );
  if (!lease) return;
  const result = await load(
    state.config === config ? state.current?.version : undefined,
    edits,
  );
  let current = state.current;
  if (result) {
    const hash = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(result.body),
    );
    const key =
      "v1/" +
      Array.from(new Uint8Array(hash), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("") +
      ".json";
    await bucket.put(key, result.body);
    current = { key, version: result.version };
  }
  await bucket.put(
    pointer,
    JSON.stringify({ current, config, nextCheck: Date.now() + intervalMs }),
    { onlyIf: { etagMatches: lease.etag } },
  );
}

function unavailable() {
  return new Response("Model catalog not ready", {
    status: 503,
    headers: { "Retry-After": "60", "Cache-Control": "no-store" },
  });
}

export async function serveCatalog(
  request: Request,
  bucket: R2Bucket | undefined,
  ctx: Pick<ExecutionContext, "waitUntil">,
  load = latestCatalog,
): Promise<Response> {
  if (request.method !== "GET")
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  if (!bucket) return unavailable();
  const stored = await bucket.get(pointer);
  const state: State = stored
    ? stateSchema.parse(await stored.json())
    : { config, nextCheck: 0 };
  if (state.nextCheck <= Date.now()) {
    const task = refresh(bucket, state, stored?.etag, load).catch(
      (err: unknown) => {
        console.warn("Model catalog refresh failed", err);
      },
    );
    if (!state.current) {
      await task;
      const updated = await bucket.get(pointer);
      if (updated)
        state.current = stateSchema.parse(await updated.json()).current;
    } else ctx.waitUntil(task);
  }
  if (!state.current) return unavailable();
  const etag = '"' + state.current.key + '"';
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=60",
    ETag: etag,
  };
  if (request.headers.get("If-None-Match") === etag)
    return new Response(null, { status: 304, headers });
  const data = await bucket.get(state.current.key);
  return data ? new Response(data.body, { headers }) : unavailable();
}
