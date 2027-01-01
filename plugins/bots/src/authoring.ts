import type { z } from "zod";
import { evaluate, type RunProgram } from "./program.js";
import { checks, programState } from "./tasks.js";

export const authoring = [
  "For responsibilities explicitly requested by a person in this thread, list_tasks first and use manage_task. Apply requested changes directly without asking for confirmation. Say what changed after the tool succeeds. Use separate tasks for independent requests. Pause, resume, cancel, complete and run use the latest id and revision.",
  "Write and test an async Code Mode body, not a prompt schedule. For a reminder use return wake(message). For checks do the work with await tools.NAME(args); as in Code Mode, memory_bash returns JSON text. Never delegate, launch background jobs or change settings inside a program. Keep code short. Do not embed secrets. Use plain language for the task title, description and replies. Describe what the task does and when it will notify the thread. Never include source code, tool calls, raw errors or internal execution details in those fields.",
  "Use load(key) and store(key,value) for a task's private JSON state. Save a stable fingerprint to avoid duplicate notices. Normal returns stay silent; return complete() to stop, return wake(message) for a quiet turn, or return wake(message,{complete:true}) for a final wake. Tool errors should throw: a repeating task tries again later with its last saved state, so check for existing effects before repeating one. Every program needs Code Mode enabled; 5 minutes, 1000 calls, 64 KiB state.",
  "On create or edit supply checks: expected outcomes with optional fixtures and state as JSON object strings. Fixture keys are tool names; values are simulated returns. Tests never call live tools or persist state. Cover unchanged and changed inputs for monitors. Fix failed tests before saving. Do not claim mock results are real.",
].join("\n");

export async function testProgram(
  run: RunProgram,
  thread: string,
  code: string,
  cases: z.infer<typeof checks>,
  signal: AbortSignal,
) {
  const results: string[] = [];
  for (const item of checks.parse(cases)) {
    const state = programState.parse(JSON.parse(item.state ?? "{}"));
    const fixtures = programState.parse(JSON.parse(item.fixtures ?? "{}"));
    const outcome = await evaluate(
      (id, args) => run(id, { ...args, fixtures }),
      thread,
      code,
      state,
      signal,
    );
    programState.parse(outcome.state);
    const { message, complete } = outcome.decision;
    const actual = message
      ? complete
        ? "final wake"
        : "wake"
      : complete
        ? "complete"
        : "silent";
    if (item.expect !== actual)
      throw new Error(
        "Test " +
          (results.length + 1) +
          ": expected " +
          item.expect +
          ", got " +
          actual +
          ". No task saved.",
      );
    results.push(actual);
  }
  return results;
}
