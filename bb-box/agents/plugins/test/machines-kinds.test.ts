import { describe, expect, it } from "vitest";
import type { MachineKind } from "../machines/contract.ts";
import { callTool, deployment, newThread } from "./helpers.ts";

type Kinds = { kinds: MachineKind[]; default: string; misnamed?: string };

describe("the machine kinds a deployment names", () => {
  const kindsWith = async (env: Record<string, string>) => {
    const bb = await deployment(env);
    try {
      return await bb.api<Kinds>("sawyer", "GET", "/api/v1/machines/kinds");
    } finally {
      await bb.close();
    }
  };

  it("are any connector a plugin adds, and need no list in the server", async () => {
    const answer = await kindsWith({ AGENTS_SANDBOX: "stand-in" });
    expect(answer.default).toBe("stand-in");
    expect(answer.misnamed).toBeUndefined();
    expect(
      (await kindsWith({ AGENTS_SANDBOX: "none" })).misnamed,
    ).toBeUndefined();
  });

  it("say which name no connector has, and the server starts all the same", async () => {
    const answer = await kindsWith({ AGENTS_SANDBOX: "daytonna" });
    expect(answer.misnamed).toMatch(
      /^AGENTS_SANDBOX is "daytonna", which no machine kind/,
    );
    expect(answer.misnamed).toContain("stand-in");
    const kinds = await kindsWith({
      AGENTS_SANDBOX: "none",
      AGENTS_SANDBOX_KINDS: "stand-in, nope",
    });
    expect(kinds.misnamed).toMatch(/^AGENTS_SANDBOX_KINDS names "nope"/);
    expect(kinds.kinds.map((kind) => kind.id)).toEqual(["stand-in"]);
  });

  it("have no built-in shell, and not the server's own computer as it is", async () => {
    for (const name of ["just-bash", "local"]) {
      const answer = await kindsWith({ AGENTS_SANDBOX: name });
      expect(answer.misnamed).toMatch(
        new RegExp(`^AGENTS_SANDBOX is "${name}", which no machine kind`),
      );
      expect(answer.kinds.map((kind) => kind.id)).not.toContain(name);
    }
    // With nothing named, a thread has no machine.
    expect((await kindsWith({ AGENTS_SANDBOX: "" })).default).toBe("none");
  });

  it("leave a person with none told where a computer comes from, and of no sandbox", async () => {
    const bb = await deployment({ AGENTS_SANDBOX: "none" });
    try {
      const thread = await newThread(bb);
      const listed = await callTool(bb, thread.id, "machines", {
        action: "list",
      });
      expect(listed.call.output).toBe(
        "There are no computers this thread may use or ask for. A person pairs a computer of their own, or has one shared with them, in the Machines app.",
      );
    } finally {
      await bb.close();
    }
  });
});
