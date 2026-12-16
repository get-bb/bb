import { defineService, local } from "./contract.js";

export interface BackgroundRun {
  readonly signal: AbortSignal;
  effect(setup: () => () => void | Promise<void>): void;
  sleep(ms?: number): Promise<void>;
}
export type BackgroundWork = (run: BackgroundRun) => void | Promise<void>;
export const Background = defineService("background", {
  service: local<(name: string, start: BackgroundWork) => void>(),
  schedule: local<(name: string, cron: string, work: BackgroundWork) => void>(),
});
