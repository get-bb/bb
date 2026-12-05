import { describe, expect, it } from "vitest";
import {
  sendShellCommand,
  subscribeToShellCommands,
  type ShellCommand,
} from "./shell-commands";

describe("shell command bus", () => {
  it("stops delivering after unsubscribe", () => {
    const seen: ShellCommand[] = [];
    subscribeToShellCommands((command) => seen.push(command))();
    expect(sendShellCommand({ kind: "reload" })).toBe(false);
    expect(seen).toHaveLength(0);
  });
});
