import type { StandardSchemaV1 } from "@standard-schema/spec";
import * as v from "valibot";
import { defineService, hook, local } from "./contract.js";

export interface AgentCall {
  threadId: string;
  projectId: string;
  callId: string;
  signal: AbortSignal;
}
export type AgentToolResult =
  | string
  | {
      content: (
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      )[];
      isError?: boolean;
    };
export interface AgentTool<Input> {
  name: string;
  description: string;
  instructions?: string;
  alwaysListed?: boolean;
  presentation?: {
    label?: { pending: string; completed: string };
    icon?: { glyph: string };
    suppress?: boolean;
    tint?: { light: string; dark: string };
  };
  input: StandardSchemaV1<unknown, Input>;
  execute(
    input: Input,
    call: AgentCall,
  ): AgentToolResult | Promise<AgentToolResult>;
}

const id = v.pipe(v.string(), v.nonEmpty());
export const Agents = defineService("agents", {
  tool: local<<Input>(tool: AgentTool<Input>) => void>(),
  configure: hook({
    input: v.object({
      thread: v.object({ id }),
      project: v.object({ id }),
      origin: v.object({ pluginId: v.nullable(id) }),
    }),
    output: v.strictObject({
      tools: v.array(
        v.union([
          id,
          v.strictObject({
            name: id,
            parameters: v.record(v.string(), v.unknown()),
          }),
        ]),
      ),
      skills: v.array(id),
      instructions: v.optional(v.string()),
    }),
  }),
});
