import { describe, expect, it, vi } from "vitest";
import {
  runCommand,
  setupCommandOutputTestEnvironment,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { registerPluginCommands } from "../../commands/plugin.js";

function settingsResponse(value: number): Response {
  return new Response(
    JSON.stringify({
      ok: true,
      schema: {
        retries: { type: "number", label: "Retries", default: 3 },
      },
      values: { retries: value },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("bb plugin config", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerPluginCommands(program, () => "http://server");

  it("accepts a negative number while preserving unknown-option errors", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(settingsResponse(3))
      .mockResolvedValueOnce(settingsResponse(-4.5));

    await runCommand(
      ["plugin", "config", "demo", "set", "retries", "-4.5"],
      register,
    );

    expect(fetch).toHaveBeenNthCalledWith(
      2,
      "http://server/api/v1/plugins/demo/settings",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ values: { retries: -4.5 } }),
      }),
    );

    vi.mocked(fetch).mockClear();
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    await expect(
      runCommand(
        ["plugin", "config", "demo", "set", "retries", "3", "--bogus"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(stderr).toHaveBeenCalledWith("error: unknown option '--bogus'\n");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("passes a complete selected option and rejects unknown waits before writing", async () => {
    const response = (maximumWait: string) =>
      Response.json({
        ok: true,
        schema: {
          maximumWait: {
            type: "select",
            label: "Maximum automatic wait",
            options: ["6 hours", "24 hours", "No limit"],
            default: "6 hours",
          },
        },
        values: { maximumWait },
      });
    vi.mocked(fetch)
      .mockResolvedValueOnce(response("6 hours"))
      .mockResolvedValueOnce(response("No limit"))
      .mockResolvedValueOnce(response("No limit"));
    const set = (value: string) =>
      runCommand(
        ["plugin", "config", "demo", "set", "maximumWait", value],
        register,
      );
    await set("No limit");
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      "http://server/api/v1/plugins/demo/settings",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ values: { maximumWait: "No limit" } }),
      }),
    );
    await expect(set("12 hours")).rejects.toThrow("process.exit:1");
    expect(console.error).toHaveBeenCalledWith(
      'Error: Setting "maximumWait" must be one of: 6 hours, 24 hours, No limit',
    );
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("rejects a negative value passed to unset", async () => {
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    await expect(
      runCommand(
        ["plugin", "config", "demo", "unset", "retries", "-1"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(stderr).toHaveBeenCalledWith("error: unknown option '-1'\n");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["ordinary extra value", ["extra"]],
    ["negative value after --", ["--", "-1"]],
  ])("rejects the %s passed to unset", async (_, extraArgs) => {
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    await expect(
      runCommand(
        ["plugin", "config", "demo", "unset", "retries", ...extraArgs],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(stderr).toHaveBeenCalledWith(
      "error: too many arguments for 'config'. Expected 3 arguments but got 4.\n",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("unsets a setting when no value is passed", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(settingsResponse(3));

    await runCommand(
      ["plugin", "config", "demo", "unset", "retries"],
      register,
    );

    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "http://server/api/v1/plugins/demo/settings",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ values: { retries: null } }),
      }),
    );
  });

  it("rejects a non-finite number before sending an update", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(settingsResponse(3));

    await expect(
      runCommand(
        ["plugin", "config", "demo", "set", "retries", "Infinity"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(console.error).toHaveBeenCalledWith(
      'Error: Setting "retries" is a number — pass a finite number.',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
