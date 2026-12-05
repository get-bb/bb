import { describe, expect, it, vi } from "vitest";
import {
  collectLogLines,
  setupCommandOutputTestEnvironment,
  runCommand,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

describe("bb thread env", () => {
  setupCommandOutputTestEnvironment();
  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");
  const links = {
    environments: [
      { environmentId: "env-shared", origin: "attached", linkedAt: 2_000 },
      { environmentId: "env-made", origin: "made", linkedAt: 1_000 },
    ],
  };

  it("lists each linked environment with how it was linked, and says so when there is none", async () => {
    const list = vi.fn(async () => links);
    stubServerApi({ "v1.threads.:id.environments.$get": list });

    await runCommand(["thread", "env", "list", "thr-1"], register);

    expect(list).toHaveBeenCalledWith({ param: { id: "thr-1" } });
    const lines = collectLogLines(vi.mocked(console.log)).join("\n");
    expect(lines).toMatch(/env-shared\s+attached\s+1970-01-01T00:00:02\.000Z/u);
    expect(lines).toMatch(/env-made\s+made\s+1970-01-01T00:00:01\.000Z/u);

    vi.mocked(console.log).mockClear();
    list.mockResolvedValueOnce({ environments: [] });
    await runCommand(["thread", "env", "list", "thr-1"], register);
    expect(collectLogLines(vi.mocked(console.log))).toEqual([
      "No work environments",
    ]);
  });

  it("attaches and detaches the named environment on the named thread, and prints the links as JSON when asked", async () => {
    const attach = vi.fn(async () => links);
    const detach = vi.fn(async () => ({ environments: [] }));
    stubServerApi({
      "v1.threads.:id.environments.$post": attach,
      "v1.threads.:id.environments.:environmentId.$delete": detach,
    });

    await runCommand(
      ["thread", "env", "attach", "env-shared", "thr-1", "--json"],
      register,
    );
    expect(attach).toHaveBeenCalledWith({
      param: { id: "thr-1" },
      json: { environmentId: "env-shared" },
    });
    expect(
      JSON.parse(collectLogLines(vi.mocked(console.log)).join("\n")),
    ).toEqual(links);

    vi.mocked(console.log).mockClear();
    await runCommand(
      ["thread", "env", "detach", "env-shared", "thr-1"],
      register,
    );
    expect(detach).toHaveBeenCalledWith({
      param: { id: "thr-1", environmentId: "env-shared" },
    });
    expect(collectLogLines(vi.mocked(console.log))).toEqual([
      "Environment env-shared detached from thread thr-1",
    ]);
  });
});
