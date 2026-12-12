import { afterEach, describe, expect, it, vi } from "vitest";
import { openInTarget } from "./api-host-daemon-open";

const GUIDANCE = "No SSH target configured for host host_remote.";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openInTarget", () => {
  it.each([
    [
      "the daemon's error code",
      JSON.stringify({ code: "remote_mapping_missing", message: GUIDANCE }),
      "remote_mapping_missing",
    ],
    [
      "a plain-text error from a daemon that predates error codes",
      GUIDANCE,
      null,
    ],
  ])("reads %s", async (_case, body, code) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 400 })),
    );

    await expect(
      openInTarget(27999, {
        columnNumber: null,
        context: { kind: "local" },
        lineNumber: null,
        path: "/work/notes.md",
        targetId: "vscode",
      }),
    ).rejects.toMatchObject({ code, message: GUIDANCE });
  });
});
