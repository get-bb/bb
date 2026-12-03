import { describe, expect, it } from "vitest";
import type { MachineKind } from "../machines/contract.ts";
import { deployment } from "./helpers.ts";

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
    const answer = await kindsWith({ DOCODE_SANDBOX: "stand-in" });
    expect(answer.default).toBe("stand-in");
    expect(answer.misnamed).toBeUndefined();
    expect((await kindsWith({ DOCODE_SANDBOX: "none" })).misnamed).toBeUndefined();
  });

  it("say which name no connector has, and the server starts all the same", async () => {
    const answer = await kindsWith({ DOCODE_SANDBOX: "daytonna" });
    expect(answer.misnamed).toMatch(/^DOCODE_SANDBOX is "daytonna", which no machine kind/);
    expect(answer.misnamed).toContain("stand-in");
    const kinds = await kindsWith({
      DOCODE_SANDBOX: "none",
      DOCODE_SANDBOX_KINDS: "stand-in, nope",
    });
    expect(kinds.misnamed).toMatch(/^DOCODE_SANDBOX_KINDS names "nope"/);
    expect(kinds.kinds.map((kind) => kind.id)).toEqual(["stand-in"]);
  });

  it("have no built-in shell, and not the server's own computer as it is", async () => {
    for (const name of ["just-bash", "local"]) {
      const answer = await kindsWith({ DOCODE_SANDBOX: name });
      expect(answer.misnamed).toMatch(
        new RegExp(`^DOCODE_SANDBOX is "${name}", which no machine kind`),
      );
      expect(answer.kinds.map((kind) => kind.id)).not.toContain(name);
    }
    // With nothing named, a thread has no machine.
    expect((await kindsWith({ DOCODE_SANDBOX: "" })).default).toBe("none");
  });
});
