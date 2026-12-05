/**
 * The server's computer in the installed package (`pnpm check:package`): Machines enrolls the
 * computer the package runs on as its owner's at the first start, with the daemon the tarball
 * holds, and a thread of the owner's runs a real command there, as the user the server runs as,
 * in the server's home. Bea, a member, has no computer until one is shared with her. Started
 * with `BB_MACHINES_SERVER_COMPUTER=0`, the setting reaches Machines and nothing is enrolled:
 * the owner has no computer either, and her thread says to pair one.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import {
  cleanUp,
  frameCall,
  packageDir,
  packageName,
  type Person,
  type Running,
  tempDir,
  waitUntil,
  withTwo,
} from "../../platform/test/platform.ts";

if (packageDir === undefined)
  throw new Error("Run these with pnpm check:package.");
const installed = packageDir;

afterAll(cleanUp);

/** Do Code's API, as a person's frame calls it. */
const doCode = (platform: Running, person: Person, workspace: string) => {
  let token: string | undefined;
  return async (op: string, input: unknown) => {
    token ??= await person.frameToken("do-code");
    return frameCall(
      platform.url,
      token,
      `/api/w/${workspace}/app.bb.docode/${op}`,
      input,
    );
  };
};

type Listed = { name: string; online?: boolean; report?: { home: string } };
type Tool = { type: "tool"; status: string; output: unknown };
type State = {
  busy: boolean;
  status: string;
  messages: { role: string; parts: { type: string }[] }[];
};

test("the daemon is in the tarball, beside Machines", () => {
  expect(
    existsSync(
      join(installed, "node_modules", packageName, "apps/machines/daemon.cjs"),
    ),
  ).toBe(true);
});

test("the server's computer is the owner's, and her thread runs a command there as the server's user", async () => {
  const home = tempDir("home");
  const { platform, ada, bea, workspace } = await withTwo({
    env: { OPENROUTER_API_KEY: "", ANTHROPIC_API_KEY: "", HOME: home },
  });
  try {
    await platform.waitFor(/\[do-code\] ready/, 60_000);
    const asAda = doCode(platform, ada, workspace);
    const asBea = doCode(platform, bea, workspace);

    // Enrolled at the first start once there is an owner, and online once its daemon dialled in.
    let server: Listed | undefined;
    await waitUntil(async () => {
      const { status, body } = await asAda("machines.list", {});
      if (status !== 200) return false;
      server = (body.machines as Listed[]).find(
        (one) => one.name === "server" && one.online,
      );
      return server?.report !== undefined;
    }, 60_000);
    expect(server!.report?.home).toBe(home);
    const listed = await asBea("machines.list", {});
    expect(listed).toMatchObject({ status: 200, body: { machines: [] } });

    const requestId = () => `r-${randomBytes(8).toString("hex")}`;
    const made = await asAda("threads.create", { requestId: requestId() });
    expect(made.status).toBe(200);
    const threadId = made.body.id as string;
    const sent = await asAda("threads.send", {
      threadId,
      text: `/tool bash ${JSON.stringify({ command: "echo hi; id -un; pwd" })}`,
      requestId: requestId(),
    });
    expect(sent.status).toBe(200);
    let ran: Tool | undefined;
    await waitUntil(async () => {
      const { body } = await asAda("threads.state", { threadId });
      const state = body as State;
      if (
        state.busy ||
        state.status === "working" ||
        state.messages.at(-1)?.role !== "assistant"
      )
        return false;
      ran = state.messages
        .flatMap((message) => message.parts)
        .find((part): part is Tool => part.type === "tool");
      return ran !== undefined;
    }, 60_000);
    expect(ran, JSON.stringify(ran)).toMatchObject({ status: "done" });
    expect(String(ran!.output)).toBe(`hi\n${userInfo().username}\n${home}\n`);
  } finally {
    await platform.stop();
  }
});

test("started with BB_MACHINES_SERVER_COMPUTER=0, the server's computer is not one of the machines: the owner's thread says to pair one, and nothing runs on the server", async () => {
  const home = tempDir("home");
  const { platform, ada, workspace } = await withTwo({
    env: {
      OPENROUTER_API_KEY: "",
      ANTHROPIC_API_KEY: "",
      HOME: home,
      BB_MACHINES_SERVER_COMPUTER: "0",
    },
  });
  try {
    await platform.waitFor(/\[do-code\] ready/, 60_000);
    const asAda = doCode(platform, ada, workspace);
    // The owner has signed up: on, her computer would be made now.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const listed = await asAda("machines.list", {});
    expect(listed).toMatchObject({ status: 200, body: { machines: [] } });

    const requestId = () => `r-${randomBytes(8).toString("hex")}`;
    const made = await asAda("threads.create", { requestId: requestId() });
    expect(made.status).toBe(200);
    const threadId = made.body.id as string;
    const sent = await asAda("threads.send", {
      threadId,
      text: `/tool bash ${JSON.stringify({ command: "echo hi" })}`,
      requestId: requestId(),
    });
    expect(sent.status).toBe(200);
    let ran: (Tool & { notRun?: boolean }) | undefined;
    await waitUntil(async () => {
      const { body } = await asAda("threads.state", { threadId });
      const state = body as State;
      if (
        state.busy ||
        state.status === "working" ||
        state.messages.at(-1)?.role !== "assistant"
      )
        return false;
      // The last call: the one asked for, after any the agent made to find it.
      ran = state.messages
        .flatMap((message) => message.parts)
        .filter((part): part is Tool => part.type === "tool")
        .at(-1);
      return ran !== undefined;
    }, 60_000);
    expect(ran, JSON.stringify(ran)).toMatchObject({
      status: "error",
      notRun: true,
      output:
        "This thread has no machine to work on: the person who started it has no computer here. They can pair one of their own in the Machines app, or have one shared with them; this thread then works on it.",
    });
    // No daemon was started for it: its folder in Machines' data was never made.
    expect(
      readdirSync(join(platform.dataDir, "apps", "machines")).includes(
        "server-daemon",
      ),
    ).toBe(false);
  } finally {
    await platform.stop();
  }
});
