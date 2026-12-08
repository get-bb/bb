/** Machines in the installed tarball, including its bundled daemon. */
import { existsSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { withToken } from "../../platform/test/git.ts";
import {
  cleanUp,
  frameCall,
  packageDir,
  packageName,
  type Person,
  tempDir,
  waitUntil,
  withTwo,
} from "../../platform/test/platform.ts";

if (packageDir === undefined)
  throw new Error("Run these with pnpm check:package.");
const installed = packageDir;
afterAll(cleanUp);

const client =
  (person: Person, workspace: string) =>
  async (op: string, input = {}) =>
    frameCall(
      person.url,
      await person.frameToken("machines"),
      "/api/w/" + workspace + "/app.bb.machines/" + op,
      input,
    );

test("the daemon is in the tarball, beside Machines", () => {
  expect(
    existsSync(
      join(installed, "node_modules", packageName, "apps/machines/daemon.cjs"),
    ),
  ).toBe(true);
});

test("the server's computer is the owner's, and runs a command as the server's user", async () => {
  const home = realpathSync(tempDir("home"));
  const { platform, ada, bea, workspace } = await withTwo({
    env: { HOME: home },
  });
  try {
    await platform.waitFor(/\[machines\] ready/, 60_000);
    const asAda = client(ada, workspace);
    const asBea = client(bea, workspace);
    let server: { id: string; home: string } | undefined;
    await waitUntil(async () => {
      const { status, body } = await asAda("list");
      if (status !== 200) return false;
      server = body.machines.find(
        (one: { server: boolean; online: boolean }) => one.server && one.online,
      );
      return server?.home !== undefined;
    }, 60_000);
    expect(server?.home).toBe(home);
    expect(await asBea("list")).toMatchObject({
      status: 200,
      body: { machines: [] },
    });
    // A frame may list computers but cannot run commands. Use the owner's
    // personal token, as a caller outside the browser would.
    const made = await ada.call("POST", "/shell/tokens", {
      name: "Package test",
    });
    expect(made.status, JSON.stringify(made.body.error ?? {})).toBe(200);
    const ran = await withToken(
      platform,
      made.body.token,
      "/api/w/" + workspace + "/app.bb.machines/exec.start",
      {
        machine: server!.id,
        run: "packaged",
        command: "echo hi; id -un; pwd",
        waitMs: 25_000,
      },
    );
    expect(ran).toMatchObject({
      status: 200,
      body: {
        exitCode: 0,
        output: "hi\n" + userInfo().username + "\n" + home + "\n",
      },
    });
  } finally {
    await platform.stop();
  }
});

test("the setting to turn off the server's computer reaches the installed app", async () => {
  const { platform, ada, workspace } = await withTwo({
    env: { HOME: tempDir("home"), BB_MACHINES_SERVER_COMPUTER: "0" },
  });
  try {
    await platform.waitFor(/\[machines\] ready/, 60_000);
    expect(
      await client(ada, workspace)("list", { settle: true }),
    ).toMatchObject({
      status: 200,
      body: { machines: [] },
    });
    expect(
      existsSync(join(platform.dataDir, "apps/machines/server-daemon")),
    ).toBe(false);
  } finally {
    await platform.stop();
  }
});
