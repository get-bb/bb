// @effect-diagnostics nodeBuiltinImport:off - reads ChatView's source on disk.
// ChatView's send has no render harness of its own (the frame suite drives it end to end), so
// what must be read at the press, before the send waits for anything, is checked in its source:
// whatever is read after an `await` can have changed meanwhile, in this tab or another.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const source = NodeFS.readFileSync(
  NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "ChatView.tsx"),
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
});
