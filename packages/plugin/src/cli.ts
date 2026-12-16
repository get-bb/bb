import { defineService, local } from "./contract.js";

export interface CliContext {
  cwd?: string;
  threadId?: string;
  projectId?: string;
  signal?: AbortSignal;
}

export interface CliResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

export interface CliRegistration {
  name: string;
  summary: string;
  commands?: Array<{ name: string; summary: string; usage: string }>;
  rendersHelp?: boolean;
  run(argv: string[], context: CliContext): CliResult | Promise<CliResult>;
}

export const Cli = defineService("cli", {
  register: local<(registration: CliRegistration) => void>(),
});
