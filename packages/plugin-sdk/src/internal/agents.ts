import type { PluginAgents } from "@get-bb/plugin-sdk";
import { scoped } from "../service.js";
import { publishedSchema } from "./published-schema.js";
import type { Agents, AgentBindings } from "../agents.js";
export function agentService(
  registrar: PluginAgents,
  signal: AbortSignal,
  direct: boolean,
): Agents {
  const bindings: AgentBindings = {
    mcpServers(resolve) {
      signal.throwIfAborted();
      if (typeof resolve !== "function")
        throw new TypeError("Expected an MCP servers callback");
      registrar.experimental_contributeMcpServers((session) => {
        signal.throwIfAborted();
        return resolve(session);
      });
    },
    toolSource(source) {
      signal.throwIfAborted();
      if (
        typeof source?.list !== "function" ||
        typeof source.execute !== "function"
      )
        throw new TypeError("Expected tool source list and execute callbacks");
      registrar.experimental_registerToolSource({
        ...source,
        list(session) {
          signal.throwIfAborted();
          return source.list(session);
        },
        execute(name, input, call) {
          return source.execute(name, input, {
            ...call,
            signal: scoped(signal, call),
          });
        },
      });
    },
    tool(definition) {
      signal.throwIfAborted();
      const { input, execute, alwaysListed, ...fields } = definition;
      if (typeof execute !== "function")
        throw new TypeError("Expected a tool execute callback");
      if (
        input?.["~standard"]?.version !== 1 ||
        typeof input["~standard"].validate !== "function"
      )
        throw new TypeError("Expected Standard Schema v1 input");
      const parameters = publishedSchema(input, "input", "agent tool");
      registrar.registerTool({
        ...fields,
        parameters,
        experimental_alwaysListed: alwaysListed,
        async execute(value: unknown, call) {
          const invocation = scoped(signal, call);
          const parsed = await input["~standard"].validate(value);
          invocation.throwIfAborted();
          if (parsed.issues)
            throw new TypeError(
              "Invalid arguments for tool " +
                fields.name +
                ": " +
                parsed.issues.map((issue) => issue.message).join("; "),
            );
          return execute(parsed.value, { ...call, signal: invocation });
        },
      });
    },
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
  return direct
    ? { tool: bindings.tool, toolSource: bindings.toolSource }
    : bindings;
}
