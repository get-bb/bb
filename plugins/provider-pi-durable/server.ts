import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createPiBridge, reportProblem } from "./src/bridge.js";
import { providerDeclaration } from "./src/declaration.js";
import { createEchoModels } from "./src/echo-model.js";
import { createThreadHarnesses } from "./src/harness.js";
import { waitTool, type AgentTool } from "./src/tools.js";

export default function plugin(bb: BbPluginApi): void {
  const echo = createEchoModels();
  const tools: AgentTool[] = [waitTool];
  const log = (message: string, detail?: unknown): void => {
    bb.log.warn(
      detail === undefined
        ? message
        : `${message}: ${detail instanceof Error ? detail.message : String(detail)}`,
    );
  };
  const registered = bb.providers.register({
    ...providerDeclaration,
    experimental_placement: "server",
    experimental_serverBridge: (host) =>
      createPiBridge({
        harnesses: createThreadHarnesses({
          directory: bb.storage.experimental_directory(),
          extensions: [
            { name: "bb.tools", tools: tools.map((entry) => entry.tool) },
          ],
          resolveModels: () => echo.models,
          onReport: reportProblem(log),
        }),
        host,
        log,
        presenters: new Map(
          tools.map((entry) => [entry.tool.name, entry.presenter]),
        ),
      }),
  });
  bb.onDispose(() => {
    registered.dispose();
  });
}
