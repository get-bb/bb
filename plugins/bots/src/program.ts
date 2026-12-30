import type {
  AgentProgram,
  AgentProgramResult,
} from "@get-bb/plugins/bb-harness";
import { decision } from "./tasks.js";

export const programTools = [
  "machines",
  "thread_environments",
  "bash",
  "read",
  "write",
  "edit",
  "save_attachment",
  "skill",
  "bb",
  "web_search",
  "browser",
  "memory_bash",
  "list_tasks",
  "wait",
];

export type RunProgram = (
  threadId: string,
  program: AgentProgram,
) => Promise<AgentProgramResult>;

export function source(code: string) {
  return [
    'const wake=(message,{complete=false}={})=>{if(typeof message!=="string")throw Error("wake requires a message");return {kind:"wake",message,complete}};',
    'const complete=()=>({kind:"complete"});',
    "const output=await (async()=>{",
    code,
    "})();",
    'if(output?.kind==="wake")return {message:output.message??null,complete:output.complete};',
    'return {complete:output?.kind==="complete"};',
  ].join("\n");
}

export async function evaluate(
  run: RunProgram,
  threadId: string,
  code: string,
  state: Record<string, unknown>,
  signal: AbortSignal,
) {
  const result = await run(threadId, {
    code: source(code),
    store: state,
    signal,
  });
  const parsed = decision.safeParse(result.value);
  if (!parsed.success)
    throw new Error("Return wake(message), complete(), or nothing.");
  return { state: result.store, decision: parsed.data };
}
