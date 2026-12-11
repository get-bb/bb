import type {} from "@get-bb/plugin-sdk/next";

export interface RetryDecisions {
  getDecision(threadId: string): Promise<{ requestId: string } | null>;
}

declare module "@get-bb/plugin-sdk/next" {
  interface experimental_Services {
    "provider-retry:decisions": RetryDecisions;
  }
}
