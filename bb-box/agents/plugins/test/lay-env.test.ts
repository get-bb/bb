import type { Sandbox } from "@bb-box/agents-sandbox";
import { describe, expect, it } from "vitest";
import { layEnv } from "../credentials/env.ts";
import { withCredentials } from "../machines/credentialed.ts";

const header = (n: number, key: string, value: string) => ({
  [`GIT_CONFIG_KEY_${n}`]: key,
  [`GIT_CONFIG_VALUE_${n}`]: value,
});

describe("two environments for one command", () => {
  it("are laid one over the other, the upper winning a name both have", () => {
    expect(layEnv({ A: "1", B: "1" }, { B: "2", C: "2" })).toEqual({
      A: "1",
      B: "2",
      C: "2",
    });
    expect(layEnv({ A: "1" }, undefined)).toEqual({ A: "1" });
  });

  it("keep the command's own git entries as they are, and add what is given after them", () => {
    const given = {
      GIT_CONFIG_COUNT: "1",
      ...header(
        0,
        "http.https://box.example/git/.extraHeader",
        "Authorization: Bearer t",
      ),
      TOKEN: "t",
    };
    const own = {
      GIT_CONFIG_COUNT: "2",
      ...header(0, "user.name", "Ada"),
      ...header(1, "http.extraHeader", "X-Other: 1"),
    };
    expect(layEnv(given, own)).toEqual({
      TOKEN: "t",
      GIT_CONFIG_COUNT: "3",
      ...header(0, "user.name", "Ada"),
      ...header(1, "http.extraHeader", "X-Other: 1"),
      ...header(
        2,
        "http.https://box.example/git/.extraHeader",
        "Authorization: Bearer t",
      ),
    });
    // Only one side has any: it is as it was.
    expect(layEnv(given, { OTHER: "x" })).toEqual({ ...given, OTHER: "x" });
    expect(layEnv({ OTHER: "x" }, own)).toEqual({ OTHER: "x", ...own });
  });

  it("take a side whose entries are not whole as plain variables", () => {
    const given = { GIT_CONFIG_COUNT: "1", ...header(0, "a.b", "1") };
    // A count with no key under it: what git itself would refuse is left as it was given.
    expect(
      layEnv(given, { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "c.d" }),
    ).toEqual({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "c.d",
      GIT_CONFIG_VALUE_0: "1",
    });
    expect(layEnv(given, { GIT_CONFIG_COUNT: "many" })).toEqual({
      ...given,
      GIT_CONFIG_COUNT: "many",
    });
  });
});

describe("a command on a machine given credentials", () => {
  it("keeps git's entries of what was given and of the command's own environment", async () => {
    const ran: (Readonly<Record<string, string>> | undefined)[] = [];
    const bare = {
      id: "m",
      home: "/home/dev",
      capabilities: { realBinaries: true, network: true },
      fs: {},
      flush: async () => {},
      exec: async (
        _command: string,
        given: { env?: Record<string, string> },
      ) => {
        ran.push(given.env);
        return { exitCode: 0, output: "" };
      },
    } as unknown as Sandbox;
    const dressed = withCredentials(bare, {
      give: async () => ({
        env: {
          GIT_CONFIG_COUNT: "1",
          ...header(0, "http.https://box/git/.extraHeader", "A: 1"),
        },
        files: [],
      }),
      mask: async () => undefined,
      written: { get: async () => ({}), set: async () => {} },
      chmod: false,
      warn: () => {},
    });
    await dressed.exec("git fetch", {
      env: { GIT_CONFIG_COUNT: "1", ...header(0, "core.pager", "cat") },
    });
    expect(ran).toEqual([
      {
        GIT_CONFIG_COUNT: "2",
        ...header(0, "core.pager", "cat"),
        ...header(1, "http.https://box/git/.extraHeader", "A: 1"),
      },
    ]);
  });
});
