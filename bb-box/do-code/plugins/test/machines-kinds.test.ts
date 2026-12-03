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
    const answer = await kindsWith({ DOCODE_SANDBOX: "process" });
    expect(answer.default).toBe("process");
    expect(answer.misnamed).toBeUndefined();
    expect((await kindsWith({ DOCODE_SANDBOX: "none" })).misnamed).toBeUndefined();
  });

  it("say which name no connector has, and the server starts all the same", async () => {
    const answer = await kindsWith({ DOCODE_SANDBOX: "daytonna" });
    expect(answer.misnamed).toMatch(/^DOCODE_SANDBOX is "daytonna", which no machine kind/);
    expect(answer.misnamed).toContain("just-bash");
    const kinds = await kindsWith({ DOCODE_SANDBOX_KINDS: "just-bash, nope" });
    expect(kinds.misnamed).toMatch(/^DOCODE_SANDBOX_KINDS names "nope"/);
    expect(kinds.kinds.map((kind) => kind.id)).toEqual(["just-bash"]);
  });

  it("say of the machine on this server that it can read everyone's data", async () => {
    const answer = await kindsWith({ DOCODE_SANDBOX: "local" });
    const local = answer.kinds.find((kind) => kind.id === "local");
    expect(local?.description).toContain("runs as the server: can read everyone's data");
  });
});
