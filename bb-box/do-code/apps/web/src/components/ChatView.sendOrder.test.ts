// @effect-diagnostics nodeBuiltinImport:off - reads ChatView's source on disk.
// ChatView's send has no render harness of its own (the frame suite drives it end to end), so
// what must be read at the press, before the send waits for anything, is checked in its source:
// whatever is read after an `await` can have changed meanwhile, in this tab or another.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const source = NodeFS.readFileSync(
  NodePath.join(
    NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
    "ChatView.tsx",
  ),
  "utf8",
);

/** The body of `onSend`, from its head to the next handler the component declares. */
function onSendBody(): string {
  const start = source.indexOf("const onSend = async (");
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("\n  const on", start + 1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("ChatView's send", () => {
  it("waits for a thread's messages to load, rather than doing nothing", () => {
    // A press on a thread just opened, while its messages load, did nothing: the composer was
    // told to refuse any send then ("Messages loading"), and Enter left the words where they were.
    expect(source).not.toContain('"Messages loading"');
    // It waits in the send line instead, and is made once they are in.
    const whenFree = source.slice(
      source.indexOf("const onComposerSendWhenFree"),
    );
    const holds = whenFree.slice(0, whenFree.indexOf("];"));
    expect(holds).toContain("threadLoadingRef");
    expect(source).toMatch(/threadLoadingRef\.current = threadDetailLoading;/u);
  });

  it("reads where a new thread is to work at the press, before it waits for anything", () => {
    const body = onSendBody();
    const read = body.indexOf("readWhereHint()");
    const firstWait = body.search(/\bawait\b/u);
    expect(read).toBeGreaterThan(-1);
    expect(firstWait).toBeGreaterThan(-1);
    // An upload waited for, the dock, or a held press: a choice changed meanwhile in another tab
    // must not be what the first message carries.
    expect(body.slice(0, read)).not.toMatch(/\bawait\b/u);
    // And it is read once: nothing later in the send reads it again.
    expect(source.split("readWhereHint()").length - 1).toBe(1);
  });

  it("puts nothing back into the composer itself: what was not sent goes back by the one rule", () => {
    const body = onSendBody();
    // Writing the composer's words or contexts directly is how a refused send replaced a newer
    // draft, or was dropped for one; giveBack.ts puts it back before what was written since.
    expect(body).not.toMatch(/\b(?:setComposerDraft|addComposerDraft)\w*\(/u);
    // A refused send, waited or not.
    expect(body.match(/\bgiveBackStable\(/gu)).toHaveLength(1);
  });
});

describe("ChatView's Resume", () => {
  it("lets a held queue go and sends nothing of its own then (resumeThread.ts)", () => {
    const start = source.indexOf("const onResume = async () => {");
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf("\n  const on", start + 1));
    // It sent "Continue where you left off." as the person's words, then let the held queue go:
    // four messages for three. How it resumes is resumeThread's, tested there.
    expect(body).not.toContain("Continue where you left off.");
    expect(body).toMatch(
      /\bhowToResume\(\{ resumableRunId, hasHeldQueuedRuns \}\)/u,
    );
    expect(body).toMatch(/\bresumeThread\(how,/u);
  });
});
