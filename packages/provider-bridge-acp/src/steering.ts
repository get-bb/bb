import { z } from "zod";
import type { AcpContentBlock } from "./wire.js";

export type AcpSteerOutcome = "injected" | "promptRequired" | "refused";

export interface AcpSteerAgent {
  readonly sessionId: string;
  request<TResult>(
    method: string,
    params: Record<string, unknown>,
    resultSchema: z.ZodType<TResult>,
  ): Promise<TResult>;
}

export interface AcpSteerMessage {
  readonly prompt: readonly AcpContentBlock[];
  accept(): void;
}

export interface AcpSessionSteering {
  takes(prompt: readonly AcpContentBlock[]): boolean;
  send(
    agent: AcpSteerAgent,
    message: AcpSteerMessage,
  ): Promise<AcpSteerOutcome>;
}

const sessionSteeringResultSchema = z
  .object({ outcome: z.string() })
  .passthrough();

export const SESSION_STEERING: AcpSessionSteering = {
  takes: () => true,
  async send(agent, message) {
    const result = await agent.request(
      "_session/steering",
      {
        sessionId: agent.sessionId,
        prompt: message.prompt,
        _meta: { steering: { idleBehavior: "promptRequired" } },
      },
      sessionSteeringResultSchema,
    );
    switch (result.outcome) {
      case "injected":
      case "startedNewTurn":
        return "injected";
      case "promptRequired":
        return "promptRequired";
      default:
        return "refused";
    }
  },
};
