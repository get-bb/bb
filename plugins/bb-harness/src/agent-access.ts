import {
  hook,
  ToolTask,
  type ConversationId,
} from "@earendil-works/pi-durable";
import type { ServerBridgeHost } from "@get-bb/plugin";
import {
  capabilitySchema,
  type AgentCapabilities,
  type AgentProfile,
} from "../contract.js";

export type Capability = keyof AgentCapabilities;
const permission: Record<Exclude<Capability, "webSearch">, string> = {
  bbSdk: "Call the bb SDK with your access",
  machines: "Inspect your machines and thread environments",
  filesystem: "Read or change files on a connected machine",
  shell: "Run a command with the machine user's access",
  browser: "Use Browser Automation (scripts run with machine access)",
  skills: "Read skills from bb or a connected machine",
  pluginTools: "Run an installed plugin tool with your access",
  subagents:
    "Start a visible bb harness child with its own full tool access and model usage",
};

export function agentAccess(
  profile: AgentProfile,
  host: ServerBridgeHost,
  actions: ReadonlyMap<string, Capability>,
  unprompted: ReadonlySet<string>,
  scoped: <T>(
    id: ConversationId,
    fn: (thread: string) => T | Promise<T>,
  ) => Promise<T>,
) {
  const source = profile.capabilities;
  async function enabled(threadId: string): Promise<AgentCapabilities> {
    return capabilitySchema.parse(
      typeof source === "function" ? await source(threadId) : (source ?? {}),
    );
  }
  async function check(threadId: string, key: Capability) {
    if (!(await enabled(threadId))[key])
      throw new Error("Agent capability disabled: " + key);
  }
  const approval = hook(ToolTask, {
    async beforeTool(call, api) {
      if (unprompted.has(call.name)) return undefined;
      const key = actions.get(call.name) ?? "pluginTools";
      if (key === "webSearch") return undefined;
      if (
        key === "bbSdk" &&
        (call.arguments.method === "help" || call.arguments.method === "self")
      )
        return undefined;
      const json = JSON.stringify(call.arguments, null, 2);
      if (json.length > 16000)
        return {
          block:
            "Arguments too large for approval. Split this operation into smaller requests.",
        };
      return scoped(api.conversationId, async (threadId) => {
        await check(threadId, key);
        const answer = await host.requestInteraction({
          threadId,
          providerTurnId: null,
          payload: {
            kind: "user_question",
            questions: [
              {
                id: "authorize",
                prompt:
                  (call.name === "delegated_work" && key === "subagents"
                    ? "Review delegated child threads and their output"
                    : permission[key]) +
                  "?\n\n" +
                  call.name +
                  "\n" +
                  json,
                multiSelect: false,
                allowFreeText: false,
                required: true,
                options: [
                  { value: "deny", label: "Deny" },
                  { value: "allow", label: "Allow once" },
                ],
              },
            ],
          },
        });
        if (
          !("kind" in answer) ||
          answer.kind !== "user_answer" ||
          answer.answers.authorize?.selected[0] !== "allow"
        )
          return { block: "The owner declined this tool call." };
        return undefined;
      });
    },
  });
  return { enabled, check, approval };
}
