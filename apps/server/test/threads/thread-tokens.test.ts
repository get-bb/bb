import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveThread, markThreadDeleted } from "@bb/db";
import { describe, expect, it } from "vitest";
import { createThreadTokens } from "../../src/services/threads/thread-tokens.js";
import { seedThread, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("thread tokens", () => {
  it("verify only for the thread they were issued to while it is live", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread } = seedThreadFixture(harness);
      const other = seedThread(harness.deps, { projectId: project.id });
      const tokens = harness.deps.threadTokens;
      const token = tokens.issue(thread.id);

      expect(tokens.verify({ threadId: thread.id, token })).toBe(true);
      expect(tokens.verify({ threadId: other.id, token })).toBe(false);
      expect(
        tokens.verify({ threadId: thread.id, token: tokens.issue(other.id) }),
      ).toBe(false);
      expect(
        tokens.verify({
          threadId: thread.id,
          token: `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`,
        }),
      ).toBe(false);
      expect(tokens.verify({ threadId: thread.id, token: "" })).toBe(false);
      expect(tokens.verify({ threadId: "thr_missing", token })).toBe(false);

      archiveThread(harness.db, harness.hub, thread.id);
      expect(tokens.verify({ threadId: thread.id, token })).toBe(false);

      const otherToken = tokens.issue(other.id);
      markThreadDeleted(harness.db, harness.hub, { threadId: other.id });
      expect(tokens.verify({ threadId: other.id, token: otherToken })).toBe(
        false,
      );
    });
  });

  it("keep verifying after a restart and only with the same data directory", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const token = harness.deps.threadTokens.issue(thread.id);

      const restarted = await createThreadTokens({
        dataDir: harness.deps.config.dataDir,
        db: harness.db,
      });
      expect(restarted.verify({ threadId: thread.id, token })).toBe(true);

      const otherDataDir = await mkdtemp(join(tmpdir(), "bb-thread-tokens-"));
      try {
        const otherServer = await createThreadTokens({
          dataDir: otherDataDir,
          db: harness.db,
        });
        expect(otherServer.verify({ threadId: thread.id, token })).toBe(false);
      } finally {
        await rm(otherDataDir, { recursive: true, force: true });
      }
    });
  });
});
