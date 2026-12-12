import type { PluginAgents } from "@get-bb/plugin-sdk";
import type { Agents } from "../agents.js";
export function agentService(
  registrar: PluginAgents,
  signal: AbortSignal,
): Agents {
  return {
    configure(select) {
      signal.throwIfAborted();
      if (typeof select !== "function")
        throw new TypeError("Expected an agent configuration callback");
      registrar.configure((session) => {
        signal.throwIfAborted();
        const { tools = [], skills = [], instructions } = select(session);
        return { tools, skills, instructions };
      });
    },
    instructions(resolve) {
      signal.throwIfAborted();
      if (typeof resolve !== "function")
        throw new TypeError("Expected an instructions callback");
      registrar.contributeInstructions((context) => {
        signal.throwIfAborted();
        return resolve(context);
      });
    },
  };
}
