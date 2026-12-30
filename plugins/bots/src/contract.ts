import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";
import { command, task } from "./tasks.js";

export const id = z.string().min(1).max(200);
const choice = (n: number) => z.number().int().nonnegative().lt(n);
export const appearance = z.tuple([
  choice(6),
  choice(10),
  choice(4),
  choice(4),
]);
export type Look = z.infer<typeof appearance>;
export function generatedLook(thread: string): Look {
  let h = 7;
  for (const c of thread) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return [
    h % 6,
    ((h >>> 4) & 255) % 10,
    (h >>> 12) & 3,
    1 + (((h >>> 16) & 255) % 3),
  ];
}
export const followUp = z.strictObject({
  at: z.number().int().positive().max(8640000000000000),
  prompt: z.string().trim().min(1).max(2000),
});
export type FollowUp = z.infer<typeof followUp>;
export const goal = z.string().trim().max(2000);
export const followUpLimit = 3;
export const learnedLimit = 8000;
export const learning = z.string().trim().min(1).max(1000);
const capabilities = z.strictObject({
  webSearch: z.boolean(),
  machines: z.boolean(),
  filesystem: z.boolean(),
  shell: z.boolean(),
  skills: z.boolean(),
  browser: z.boolean(),
  pluginTools: z.boolean(),
  bbSdk: z.boolean(),
  subagents: z.boolean(),
});
export type BotCapabilities = z.infer<typeof capabilities>;
export const defaultCapabilities: BotCapabilities = {
  webSearch: true,
  machines: true,
  filesystem: true,
  shell: true,
  skills: true,
  browser: true,
  pluginTools: true,
  bbSdk: true,
  subagents: true,
};
const additions = {
  autoMemory: z.boolean(),
  learned: z.string().max(learnedLimit),
  goal,
  followUp: followUp.nullable(),
  quiet: z.boolean(),
};
const configuration = z
  .object({
    ...additions,
    look: appearance,
    persona: z.string().max(2000),
    memory: z.string().max(8000),
    paused: z.boolean(),
  })
  .strict();
export const patch = configuration
  .extend({
    capabilities: capabilities.partial(),
    expectedLearned: additions.learned,
  })
  .partial();
export type Changes = z.infer<typeof patch>;
export const profile = configuration.extend({
  legacyLearned: z.boolean().default(false),
  capabilities: capabilities
    .extend({ bbSdk: z.boolean().default(true) })
    .default(defaultCapabilities),
  autoMemory: additions.autoMemory.default(true),
  learned: additions.learned.default(""),
  goal: additions.goal.default(""),
  followUp: additions.followUp.default(null),
  quiet: additions.quiet.default(true),
  followUpBudget: z.number().int().min(0).max(followUpLimit).default(0),
  lastAt: z.number().nullable(),
  lastResult: z.string(),
});
export type Profile = z.infer<typeof profile>;
export function initial(key: string): Profile {
  return profile.parse({
    look: generatedLook(key),
    persona: "",
    memory: "",
    paused: false,
    lastAt: null,
    lastResult: "",
  });
}
export const memoryCommand = z.strictObject({
  command: z.string().min(1).max(16384),
});
export const memoryResult = z.strictObject({
  stdout: z.string().max(32768),
  stderr: z.string().max(32768),
  exitCode: z.number().int(),
});

export const Bots = defineService(
  "bb--bots",
  {
    appearances: state({
      output: z.record(z.string(), appearance),
      description: "Saved bot appearances by thread.",
    }),
    memoryBash: method({
      id,
      input: memoryCommand,
      output: memoryResult,
      description:
        "Run a command in this Bot’s virtual memory home, not on a host.",
    }),
    activity: state({
      id,
      output: z.array(task),
      description: "Responsibilities and recent results for this Bot.",
    }),
    task: method({
      id,
      input: command,
      output: task,
      description: "Create or manage one responsibility in this Bot thread.",
    }),
    profile: state({
      id,
      output: profile,
      description: "Settings and last dispatch for a bot.",
    }),
    update: method({
      id,
      input: patch,
      output: profile,
      description:
        "Edit this bot’s look, instructions, memory, tools, goal or follow-up.",
    }),
  },
  { version: "2.3" },
);
