import { describe, expect, it } from "vitest";
import {
  createEnvironment,
  createProject,
  createThreadSection,
  deleteThreadSection,
  noopNotifier,
  upsertHost,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { ApiError } from "../../src/errors.js";
import { createThreadRecord } from "../../src/services/threads/thread-create-helpers.js";

describe("createThreadRecord", () => {
  it.each([{}, { sendAt: Date.now() + 60_000 }])(
    "preserves placement at creation for %j",
    (mode) => {
      const db = createMigratedConnection();
      try {
        const host = upsertHost(db, noopNotifier, { name: "Test" });
        const { project } = createProject(db, noopNotifier, {
          name: "Test",
          source: {
            type: "local_path",
            hostId: host.id,
            path: "/tmp/placement",
          },
        });
        const section = createThreadSection(db, noopNotifier, {
          name: "Managers",
        });
        if (section.status !== "created") throw new Error("Expected section");
        const thread = createThreadRecord(
          { db, hub: noopNotifier },
          {
            environmentId: null,
            request: {
              ...mode,
              createdByUserId: getOwnerUserId(db),
              environment: { type: "reuse", environmentId: "env_unused" },
              sectionId: section.section.id,
              pinned: true,
              input: [],
              origin: "app",
              requestAuth: { kind: "local" },
              pluginMetadata: null,
              projectId: project.id,
              providerId: "codex",
              startedOnBehalfOf: null,
              titleFallback: null,
              visibility: "visible",
              parentNotifications: "auto",
            },
          },
        );
        expect(thread.sectionId).toBe(section.section.id);
        expect(thread.pinnedAt).not.toBeNull();
        expect(thread.pinSortKey).not.toBeNull();
      } finally {
        db.$client.close();
      }
    },
  );

  it("returns section_not_found when the section is stale by create time", () => {
    const db = createMigratedConnection();
    try {
      const deps = { db, hub: noopNotifier };
      const host = upsertHost(db, noopNotifier, {
        name: "Test Host",
      });
      const { project } = createProject(db, noopNotifier, {
        name: "Test Project",
        source: {
          hostId: host.id,
          path: "/tmp/stale-section-create-project",
          type: "local_path",
        },
      });
      const environment = createEnvironment(db, noopNotifier, {
        providerOwnsPath: false,
        hostId: host.id,
        path: "/tmp/stale-section-create-project",
        projectId: project.id,
        status: "ready",
      });
      const sectionResult = createThreadSection(db, noopNotifier, {
        name: "Race",
      });
      if (sectionResult.status !== "created") {
        throw new Error("Expected section fixture to be created");
      }
      deleteThreadSection(db, noopNotifier, {
        id: sectionResult.section.id,
      });

      try {
        createThreadRecord(deps, {
          environmentId: environment.id,
          request: {
            createdByUserId: getOwnerUserId(deps.db),
            requestAuth: { kind: "local" },
            environment: {
              environmentId: environment.id,
              type: "reuse",
            },
            sectionId: sectionResult.section.id,
            input: [],
            origin: "app",
            pluginMetadata: null,
            projectId: project.id,
            providerId: "codex",
            startedOnBehalfOf: null,
            titleFallback: null,
            visibility: "visible",
            parentNotifications: "auto",
          },
        });
        throw new Error("Expected createThreadRecord to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(404);
        expect((error as ApiError).body).toMatchObject({
          code: "section_not_found",
          message: "Section not found",
        });
      }
    } finally {
      db.$client.close();
    }
  });
});
