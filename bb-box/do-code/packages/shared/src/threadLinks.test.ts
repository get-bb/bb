import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "./types/index.ts";

import {
  formatThreadLink,
  parseThreadLinkHref,
  resolveThreadLinkRef,
} from "./threadLinks.ts";

const ref = (threadId = "chat-1") => ({ threadId: ThreadId.make(threadId) });

describe("thread link destinations", () => {
  it("prefers the literal id, then the decoded id", () => {
    const source = ref("provider%3A1");
    const decoded = ref("provider:1");
    expect(resolveThreadLinkRef(source, [decoded, source])).toEqual(source);
    expect(resolveThreadLinkRef(source, [decoded])).toEqual(decoded);
  });

  it("leaves missing destinations unresolved", () => {
    expect(
      resolveThreadLinkRef(ref("provider%3A1"), [ref("other-chat")]),
    ).toBeNull();
  });
});

describe("thread links", () => {
  it("takes the thread id verbatim, percent escapes included", () => {
    expect(parseThreadLinkHref("do-code-thread://v1/mcp:1234")).toBe(
      "mcp:1234",
    );
    expect(
      parseThreadLinkHref("do-code-thread://v1/thread:delegated-task:mcp%3A1"),
    ).toBe("thread:delegated-task:mcp%3A1");
  });

  it("rejects other links and an empty id", () => {
    expect(parseThreadLinkHref("https://do.codes")).toBeNull();
    expect(parseThreadLinkHref("do-code-thread://v1/")).toBeNull();
    expect(parseThreadLinkHref("do-code-thread://v1/ ")).toBeNull();
  });

  it("formats a label that would otherwise break the Markdown link", () => {
    expect(formatThreadLink("t1", "Fix [ci] \\ build")).toBe(
      "[Fix ci build](do-code-thread://v1/t1)",
    );
    expect(formatThreadLink("t1", " ] ")).toBe("[t1](do-code-thread://v1/t1)");
  });
});
