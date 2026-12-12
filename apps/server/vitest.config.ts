import type { TestSpecification } from "vitest/node";
import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
  SharedWorkerSequencer,
} from "../../vitest.shared.js";
import { serverTestShard } from "./test/setup/server-shard.js";

class ServerSequencer extends SharedWorkerSequencer {
  override async shard(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard;
    if (shard?.count !== 2 && shard?.count !== 3) {
      return super.shard(files);
    }
    return serverTestShard(files, shard);
  }
}

export default defineWorkspaceTestConfig({
  test: {
    sequence: { sequencer: ServerSequencer },
    silent: "passed-only",
    testTimeout: 15_000,
    globalSetup: ["test/setup/migrated-db-template.ts"],
    setupFiles: [
      "test/setup/stored-event-decode-freeze.ts",
      "test/setup/warm-test-harness.ts",
      "test/setup/query-plan-guard.ts",
    ],
    env: {
      BB_DATA_DIR: "/tmp/bb-server-test",
      BB_SERVER_PORT: "49161",
      BB_HOST_DAEMON_PORT: "49162",
    },
    projects: sharedWorkerProjects({
      pkgDir: __dirname,
      name: "@bb/server",
      include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    }),
  },
});
