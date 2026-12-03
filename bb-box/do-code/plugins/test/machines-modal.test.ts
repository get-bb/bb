import { describe, expect, it } from "vitest";
import type { MachineKind } from "../machines/contract.ts";
import { DIRECT_SANDBOX } from "../machines/providers.ts";
import { deployment } from "./helpers.ts";

describe("the machines-modal plugin", () => {
  const kindsWith = async (env: Record<string, string>) => {
    const bb = await deployment(env);
    try {
      const { kinds } = await bb.api<{ kinds: MachineKind[] }>(
        "sawyer",
        "GET",
        "/api/v1/machines/kinds",
      );
      return kinds;
    } finally {
      await bb.close();
    }
  };

  it("adds Modal to the machines on offer on Node where the deployment has both tokens", async () => {
    const kinds = await kindsWith({ MODAL_TOKEN_ID: "id", MODAL_TOKEN_SECRET: "secret" });
    expect(kinds).toContainEqual(expect.objectContaining({ id: "modal", traits: DIRECT_SANDBOX }));
    const half = await kindsWith({ MODAL_TOKEN_ID: "id" });
    expect(half.map((kind) => kind.id)).not.toContain("modal");
  });
});
