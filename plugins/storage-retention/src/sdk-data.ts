import type { RetentionContext } from "./server.js";
export async function readThreads(
  ctx: Pick<RetentionContext, "threads">,
  signal?: AbortSignal,
) {
  const rows: Awaited<ReturnType<typeof ctx.threads.list>> = [];
  for (let offset = 0; ; offset += 500) {
    signal?.throwIfAborted();
    const page = await ctx.threads.list({
      includeHidden: true,
      limit: 500,
      offset,
      signal,
    });
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}
export async function readThreadsById(
  ctx: Pick<RetentionContext, "threads">,
  threadIds: readonly string[],
  signal?: AbortSignal,
) {
  const rows: Awaited<ReturnType<typeof ctx.threads.list>> = [];
  for (let offset = 0; offset < threadIds.length; offset += 200) {
    signal?.throwIfAborted();
    rows.push(
      ...(await ctx.threads.list({
        includeHidden: true,
        limit: 200,
        threadIds: threadIds.slice(offset, offset + 200),
        signal,
      })),
    );
  }
  return new Map(rows.map((thread) => [thread.id, thread]));
}
export async function readThreadsInEnvironments(
  ctx: Pick<RetentionContext, "threads">,
  environmentIds: readonly string[],
  signal?: AbortSignal,
) {
  const pages = await Promise.all(
    environmentIds.map(async (environmentId) => {
      const rows: Awaited<ReturnType<typeof ctx.threads.list>> = [];
      for (let offset = 0; ; offset += 500) {
        signal?.throwIfAborted();
        const page = await ctx.threads.list({
          environmentId,
          includeHidden: true,
          limit: 500,
          offset,
          signal,
        });
        rows.push(...page);
        if (page.length < 500) return rows;
      }
    }),
  );
  return pages.flat();
}
