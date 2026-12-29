import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";

export const id = z.string().min(1).max(200);
const choice = (n: number) => z.number().int().nonnegative().lt(n);
export const appearance = z.tuple([
  choice(6),
  choice(10),
  choice(4),
  choice(4),
  choice(3),
  choice(5),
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
    (h >>> 18) & 1,
    ((h >>> 19) & 255) % 5,
  ];
}
export const schedule = z
  .object({
    minutes: z.number().int().min(1).max(525600),
    prompt: z.string().trim().min(1).max(2000),
  })
  .strict();
const configuration = z
  .object({
    look: appearance,
    persona: z.string().max(2000),
    memory: z.string().max(8000),
    schedule: schedule.nullable(),
    paused: z.boolean(),
  })
  .strict();
export const patch = configuration.partial().strict();
export type Changes = z.infer<typeof patch>;
export const profile = configuration.extend({
  nextAt: z.number().nullable(),
  lastAt: z.number().nullable(),
  lastResult: z.string(),
});
export type Profile = z.infer<typeof profile>;
export function initial(key: string): Profile {
  return {
    look: generatedLook(key),
    persona: "",
    memory: "",
    schedule: null,
    paused: false,
    nextAt: null,
    lastAt: null,
    lastResult: "",
  };
}
export const Bots = defineService("bots", {
  appearances: state({
    output: z.record(z.string(), appearance),
    description: "Saved bot appearances by thread.",
  }),
  profile: state({
    id,
    output: profile,
    description: "Settings and last scheduled check for a bot.",
  }),
  update: method({
    id,
    input: patch,
    output: profile,
    description:
      "Change this bot’s appearance, instructions, notes, or check-in.",
  }),
});
