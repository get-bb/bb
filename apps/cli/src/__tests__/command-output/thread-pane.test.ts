import { describe, expect, it, vi } from "vitest";
import {
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

describe("bb thread pane command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");

  it("rejects an unknown action before sending a request", async () => {
    const paneAction = vi.fn(async () => ({ delivered: 1 }));
    stubServerApi({ "v1.threads.:id.pane-action.$post": paneAction });

    await expect(
      runCommand(["thread", "pane", "expand", "thr_explicit"], register),
    ).rejects.toThrow();
    expect(paneAction).not.toHaveBeenCalled();
  });
});
