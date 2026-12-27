import { EnvironmentProviders } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { PersonalFolders } from "./contract.js";
import { PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID } from "./provider-id.js";

export default definePlugin({
  inject: [EnvironmentProviders, PersonalFolders],
  apply(ctx) {
    const folders = ctx.environmentPersonalWorkspaceFolders;
    ctx.environmentProviders.register({
      apiVersion: 2,
      id: PERSONAL_WORKSPACE_ENVIRONMENT_PROVIDER_ID,
      displayName: "Personal folder",
      description: "Create a personal directory without a project.",
      icon: "Folder",
      requires: { projectless: true },
      async create({ host: machine, pathKey, signal }) {
        try {
          const created = await folders.create(
            machine.id,
            { pathKey },
            { signal },
          );
          return {
            status: "created",
            ownsPath: true,
            path: created.path,
          };
        } catch (error) {
          if (signal.aborted) throw error;
          return {
            status: "failed",
            message: error instanceof Error ? error.message : String(error),
          };
        }
      },
      async remove({ hostId, path, pathKey, signal }) {
        if (hostId === null) {
          return {
            status: "failed",
            message: "The personal folder's machine is unknown",
          };
        }
        try {
          await folders.remove(hostId, { pathKey, path }, { signal });
          return { status: "removed" };
        } catch (error) {
          if (signal.aborted) throw error;
          return {
            status: "failed",
            message: error instanceof Error ? error.message : String(error),
          };
        }
      },
    });
  },
});
