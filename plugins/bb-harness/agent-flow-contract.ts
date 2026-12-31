type MaybeAsync<T> = T | Promise<T>;

interface Answer {
  key: string;
  text: string;
  signal: AbortSignal;
}

type AfterRun = (
  threadId: string,
  run: Answer & { reason: "answer" | "terminate" },
) => MaybeAsync<void>;

export type AgentFlow =
  | {
      maxContinuations: number;
      onYield(
        threadId: string,
        answer: Answer & { continuations: number; maxContinuations: number },
      ): MaybeAsync<{ continue: string } | void>;
      afterRun?: AfterRun;
    }
  | {
      maxContinuations?: never;
      onYield?: never;
      afterRun: AfterRun;
    };
