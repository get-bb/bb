import { contract, op, type Static, Type } from "@bb-box/agents-plugin";

/** Tokens in, tokens out and US dollars: the same three numbers the usage plugin counts in. */
export const JudgedShape = Type.Object({
  input: Type.Number({ minimum: 0 }),
  output: Type.Number({ minimum: 0 }),
  cost: Type.Number({ minimum: 0 }),
});
export type Judged = Static<typeof JudgedShape>;

/**
 * Keep-going: an agent that stops on a progress update is set going again. All of it happens in
 * the agent's own turns; what is offered to others is what the asking has cost.
 */
export const keepGoing = contract("keepGoing", {
  spent: op({
    scope: "thread",
    thread: "read",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({
      /** By model, as `openrouter/<model id>`. The thread's own usage does not include it. */
      judged: Type.Record(Type.String(), JudgedShape),
    }),
    description:
      "What asking a small model whether this thread's agent meant to stop has cost, by model",
    doors: { http: { method: "GET", path: "/keepGoing/:threadId/spent" } },
  }),
});
