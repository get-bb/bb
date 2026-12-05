import { basename } from "node:path";
import type { TestSpecification } from "vitest/node";
import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
  SharedWorkerSequencer,
} from "../../vitest.shared.js";

const windowsHarnessGroups = [
  [
    "bb-harness-plugin-tools.test.ts",
    "bb-harness-skills.test.ts",
    "bb-harness-sdk-tool.test.ts",
  ],
  [
    "bb-harness-steer-restart.test.ts",
    "bb-harness-thread-made.test.ts",
    "bb-harness-sub-threads.test.ts",
    "bb-harness-steer.test.ts",
    "bb-harness-machines.test.ts",
  ],
  [
    "bb-harness-sign-in.test.ts",
    "bb-harness-attachments.test.ts",
    "bb-harness-provider.test.ts",
    "bb-harness-one-harness.test.ts",
    "bb-harness-joined.test.ts",
  ],
];

class ServerSequencer extends SharedWorkerSequencer {
  override async shard(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard;
    if (shard?.count !== windowsHarnessGroups.length) {
      return super.shard(files);
    }
    const assigned = new Set(windowsHarnessGroups[shard.index - 1]);
    const grouped = new Set(windowsHarnessGroups.flat());
    const regular = files.filter(
      (file) => !grouped.has(basename(file.moduleId)),
    );
    return [
      ...(await super.shard(regular)),
      ...files.filter((file) => assigned.has(basename(file.moduleId))),
    ];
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
