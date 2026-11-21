import { expect, it } from "vitest";
import {
  createConnection,
  createProject,
  getProjectExecutionDefaults,
  migrate,
  noopNotifier,
  upsertHost,
  upsertProjectExecutionDefaults,
} from "../src/index.js";

const PER_PROVIDER_MIGRATION_TIMESTAMP = 1798533867823;

it("keeps a project's saved defaults and then remembers a second provider beside them", () => {
  const db = createConnection(":memory:");
  migrate(db);
  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
    type: "persistent",
  });
  const { project } = createProject(db, noopNotifier, {
    name: "Saved",
    source: { type: "local_path", hostId: host.id, path: "/tmp/saved" },
  });
  db.$client.exec(`
    DROP INDEX project_execution_defaults_project_provider_idx;
    CREATE UNIQUE INDEX project_execution_defaults_project_idx
      ON project_execution_defaults (project_id);
  `);
  db.$client
    .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
    .run(PER_PROVIDER_MIGRATION_TIMESTAMP);
  db.$client
    .prepare(
      "INSERT INTO project_execution_defaults (project_id, provider_id, model, service_tier, reasoning_level, permission_mode, updated_at) VALUES (?, 'codex', 'gpt-5', 'fast', 'high', 'full', 1)",
    )
    .run(project.id);

  migrate(db);
  upsertProjectExecutionDefaults(db, {
    projectId: project.id,
    providerId: "claude-code",
    model: "claude-opus",
    reasoningLevel: "low",
    permissionMode: "auto",
    serviceTier: "default",
  });

  expect(
    getProjectExecutionDefaults(db, {
      projectId: project.id,
      providerId: "codex",
    }),
  ).toEqual({
    providerId: "codex",
    model: "gpt-5",
    reasoningLevel: "high",
    permissionMode: "full",
    serviceTier: "fast",
  });
  expect(
    getProjectExecutionDefaults(db, { projectId: project.id })?.providerId,
  ).toBe("claude-code");
});
