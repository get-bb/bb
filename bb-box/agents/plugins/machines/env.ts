import { type Sandbox, SandboxEnv } from "@bb-box/agents-sandbox";
import type { Machine } from "./contract.ts";

/** A machine a call runs on, ready to be worked on. */
export type MachineTarget = {
  readonly machine: Machine;
  readonly sandbox: Sandbox;
  /** Where the call starts: the directory the thread is working in, or the machine's home. */
  readonly cwd: string;
};

/**
 * What a tool that runs on a machine runs against. It says which machine, so that a tool which
 * needs more than files and a shell, such as a command left running, can reach it.
 */
export class MachineEnv extends SandboxEnv {
  readonly target: MachineTarget;

  constructor(target: MachineTarget) {
    super(target.sandbox, target.cwd);
    this.target = target;
  }
}
