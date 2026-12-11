import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createTestRig, firstText } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { Principal } from "../tokens.js";
import { USAGE_MIGRATIONS, createUsage } from "../usage.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

function thread(threadId: string): Principal {
  return {
    tokenId: "tok_" + threadId,
    threadId,
    projectId: "proj_1",
    hostId: null,
  };
}

function world() {
  const db = new Database(":memory:");
  for (const statement of USAGE_MIGRATIONS) db.exec(statement);
  const usage = createUsage(db);
  const current = createTestRig({
    servers: { notes: "modern", docs: "legacy" },
    gateway: {
      onToolCall: (call) => usage.recordCall(call),
      exposure: (principal, connections) =>
        usage.exposureFor(principal.threadId, connections),
    },
  });
  rig = current;
  const idOf = (slug: string): string => "mcpc_" + slug;
  return { rig: current, usage, idOf };
}

describe.each(["modern", "legacy"] as const)(
  "the tools a %s client in a thread is offered",
  (era) => {
    it("stay byte for byte the same while calls are counted and the exposure changes, and an on-demand tool is still callable", async () => {
      const { rig: current, usage, idOf } = world();
      const running = await current.connect({
        era,
        view: { kind: "aggregate" },
        principal: thread("thr_running"),
      });
      const before = JSON.stringify(await running.listTools());
      expect(before).toContain("docs__echo");
      for (let index = 0; index < 20; index += 1) {
        await running.callTool({
          name: "docs__echo",
          arguments: { text: String(index) },
        });
      }
      usage.setExposureMode(idOf("docs"), "on_demand");
      usage.flush();
      expect(JSON.stringify(await running.listTools())).toBe(before);

      const fresh = await current.connect({
        era,
        view: { kind: "aggregate" },
        principal: thread("thr_new"),
      });
      const names = (await fresh.listTools()).tools.map((tool) => tool.name);
      expect(names).toContain("notes__echo");
      expect(names).not.toContain("docs__echo");
      expect(
        firstText(
          await fresh.callTool({
            name: "docs__echo",
            arguments: { text: "unlisted" },
          }),
        ),
      ).toBe("echo(legacy): unlisted");
      const direct = await current.gateway.callTool({
        name: "docs__echo",
        arguments: { text: "direct" },
        principal: thread("thr_new"),
        signal: new AbortController().signal,
      });
      expect(firstText(direct)).toBe("echo(legacy): direct");
      const searched = await current.gateway.listTools({
        threadId: "thr_new",
        projectId: "proj_1",
      });
      expect(searched.tools.map((entry) => entry.name)).toContain("docs__echo");
    });
  },
);
