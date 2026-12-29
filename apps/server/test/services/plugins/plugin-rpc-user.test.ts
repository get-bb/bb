import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getOwnerUserId, threads, users } from "@bb/db";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { seedThreadFixture } from "../../helpers/seed.js";
import { startTestServer } from "../../helpers/test-app.js";

async function writePlugin(dir: string, name: string): Promise<string> {
  const rootDir = join(dir, name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name,
      version: "0.1.0",
      bb: {
        name: "RPC user fixture",
        description: "RPC user fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(
    join(rootDir, "server.ts"),
    "export default function plugin() {}",
  );
  return rootDir;
}

describe("rpc handler user", () => {
  it("acts for the owner, or for the person who started a verified agent's thread", async () => {
    const server = await startTestServer();
    const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-rpc-user-"));
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      for (const name of ["bb-plugin-callee", "bb-plugin-caller"]) {
        expect(
          (
            await server.pluginService.installPath(
              await writePlugin(workDir, name),
            )
          ).status,
        ).toBe("running");
      }
      const userSchema = z.object({ id: z.string() });
      const callee = server.pluginService.getApi("callee");
      if (callee === undefined) throw new Error("callee is not running");
      callee.rpc.register(
        defineRpcContract({ whoami: { input: z.null(), output: userSchema } }),
        { whoami: (_input, context) => context.experimental_user },
      );
      const ownerId = getOwnerUserId(server.db);
      const callWhoami = async (headers: Record<string, string>) => {
        const response = await fetch(
          `${server.baseUrl}/api/v1/plugins/callee/rpc/whoami`,
          {
            method: "POST",
            headers: {
              authorization: server.localAuthorization,
              "content-type": "application/json",
              ...headers,
            },
            body: "null",
          },
        );
        return response.json();
      };

      const caller = server.pluginService.getApi("caller");
      if (caller === undefined) throw new Error("caller is not running");
      await expect(
        caller.sdk.plugins.callRpc({
          pluginId: "callee",
          method: "whoami",
          input: null,
          outputSchema: userSchema,
        }),
      ).resolves.toEqual({ id: ownerId });
      expect(await callWhoami({ "x-bb-cli": "1" })).toEqual({
        ok: true,
        result: { id: ownerId },
      });

      const { thread } = seedThreadFixture(server);
      server.db
        .insert(users)
        .values({ id: "usr_teammate", displayName: "Teammate" })
        .run();
      server.db
        .update(threads)
        .set({ createdByUserId: "usr_teammate" })
        .where(eq(threads.id, thread.id))
        .run();
      const agentHeaders = {
        "x-bb-cli": "1",
        "x-bb-caller-thread": thread.id,
      };
      const proven = {
        ...agentHeaders,
        "x-bb-caller-thread-token": server.deps.threadTokens.issue(thread.id),
      };
      expect(await callWhoami(proven)).toMatchObject({
        ok: false,
        error: { code: "forbidden" },
      });
      server.pluginService.setAudience("callee", "everyone");
      expect(await callWhoami(proven)).toEqual({
        ok: true,
        result: { id: "usr_teammate" },
      });
      expect(await callWhoami(agentHeaders)).toEqual({
        ok: true,
        result: { id: ownerId },
      });
    } finally {
      await server.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await server.close();
    }
  });
});
