import { Mentions } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";

import {
  PLUGIN_GUIDE_SURFACE_PROVIDER_ID,
  pluginSurfaceAgentContext,
} from "./src/agent-reference";

export default definePlugin({
  inject: [Mentions],
  apply(ctx) {
    ctx.mentions.register({
      id: PLUGIN_GUIDE_SURFACE_PROVIDER_ID,
      label: "Plugin Guide",
      access: "everyone",
      search: () => [],
      resolve(surfaceId) {
        const context = pluginSurfaceAgentContext(surfaceId);
        if (context === null) {
          throw new Error(`Unknown Plugin Guide surface: ${surfaceId}`);
        }
        return { context };
      },
    });
    ctx.log.debug("plugin API docs loaded");
  },
});
