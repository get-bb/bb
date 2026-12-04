// A thread the person may no longer read, on the whole page (`createPage`): the platform ends
// its subscription (Ada took Bea out of her private thread), and one path drops everything the
// page held of it: its state and past, its row, and, through `onLost`, the web app's draft.
import { describe, expect, it } from "vitest";
import { CallError, Unreached } from "../../src/page/calls.ts";
import { createPage } from "../../src/page/index.ts";
import type { FollowedThread } from "../../src/page/threadViews.ts";
import { THREAD } from "./harness.ts";
import { pageHost, SECRET } from "./page-host.ts";

const opened = async () => {
  const backend = pageHost();
  const page = createPage(backend.host);
  const lost: string[] = [];
  page.onLost((threadId) => void lost.push(threadId));
  const views = (await page.threadViews())!;
  const rows = (await page.threadRows())!;
  let seen: FollowedThread | undefined;
  const stop = views.follow(THREAD, (thread) => void (seen = thread));
  await expect.poll(() => seen?.status).toBe("live");
  await expect.poll(() => rows.get(THREAD)?.id).toBe(THREAD);
  expect(JSON.stringify(seen)).toContain(SECRET);
  return { backend, views, rows, lost, stop, seen: () => seen };
};

describe("a thread the person may no longer read, on the page", () => {
  it("leaves nothing of it: not its state, not its row, and the page is told once", async () => {
    const { backend, views, rows, lost, stop, seen } = await opened();
    backend
      .topic("thread")
      ?.refused(
        new CallError(
          "thread",
          403,
          "Your access to this has ended.",
          "Forbidden",
        ),
      );
    await expect.poll(() => lost).toEqual([THREAD]);
    await expect.poll(() => seen()?.status).toBe("deleted");
    expect(JSON.stringify(seen())).not.toContain(SECRET);
    expect(JSON.stringify(views.current(THREAD))).not.toContain(SECRET);
    expect(rows.get(THREAD)).toBeUndefined();
    // Its row is not read again to find out: the refusal said it.
    expect(backend.sentOf("threads.get")).toHaveLength(0);
    stop();
  });

  it("is not lost when the platform cannot be reached: it stays as it was", async () => {
    const { backend, rows, lost, stop, seen } = await opened();
    backend
      .topic("thread")
      ?.refused(new Unreached("thread", "Do Code's server cannot be reached."));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lost).toEqual([]);
    expect(JSON.stringify(seen())).toContain(SECRET);
    expect(rows.get(THREAD)?.id).toBe(THREAD);
    stop();
  });
});
