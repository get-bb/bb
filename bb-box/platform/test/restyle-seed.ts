/** A disposable workspace for the shell pictures. Only real, member-scoped APIs write its data. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  appsDir,
  frameCall,
  helloApp,
  Person,
  startPlatform,
  tempDir,
  type Running,
} from "./platform.ts";
import { authorize, authorizeUrl, connect, register } from "./oauth.ts";
import { randomUUID } from "node:crypto";

export function startDemo() {
  const app = (id: string) =>
    fileURLToPath(new URL(`../../apps/${id}`, import.meta.url));
  return startPlatform({
    apps: appsDir(app("agents"), app("machines"), helloApp),
    env: {
      OPENROUTER_API_KEY: "",
      AGENTS_ECHO_TOKENS_PER_SECOND: "6000",
      BB_BOX_GITHUB_CLIENT_ID: "restyle-demo",
      BB_BOX_GITHUB_CLIENT_SECRET: "demo-only",
      HOME: tempDir("restyle-home"),
    },
  });
}
function ok(result: { status: number; body: any }) {
  if (result.status !== 200) throw new Error(JSON.stringify(result.body));
  return result.body;
}
export async function seedDemo(platform: Running) {
  await platform.waitFor(/\[agents\] ready/, 60000);
  const ada = new Person(platform.url);
  ok(
    await ada.signUp("Ada", "ada@example.com", { setup: platform.setupToken! }),
  );
  const invite = async () =>
    ok(await ada.call("POST", "/shell/invitations")).token;
  const grace = new Person(platform.url);
  ok(
    await grace.signUp("Grace Hopper", "grace@example.com", {
      invitation: await invite(),
    }),
  );
  ok(
    await new Person(platform.url).signUp(
      "Linus Pauling",
      "linus@example.com",
      { invitation: await invite() },
    ),
  );
  const workspace = ok(await ada.call("GET", "/shell/me")).workspace.id;
  const agentCalls = async (person: Person) => {
    const token = await person.frameToken("agents");
    return async (op: string, input: unknown) =>
      ok(
        await frameCall(
          platform.url,
          token,
          `/api/w/${workspace}/app.bb.agents/${op}`,
          input,
        ),
      );
  };
  const agents = await agentCalls(ada),
    teammate = await agentCalls(grace);
  ok(
    await ada.call(
      "POST",
      "/shell/apps",
      readFileSync(
        new URL("../../packages/starter/dist/starter.tgz", import.meta.url),
      ),
    ),
  );
  ok(await ada.call("DELETE", "/shell/apps/hello", { with: [] }));
  ok(
    await ada.call("POST", "/shell/tokens", {
      name: "Release checks",
      days: 7,
    }),
  );
  const clientId = await register(
    platform,
    ["http://127.0.0.1/callback"],
    "Workspace notebook",
  );
  await connect(platform, ada, { clientId });
  const approval = await authorize(
    authorizeUrl(platform, clientId, "http://127.0.0.1:50001/callback").url,
  );
  const token = await ada.frameToken("machines");
  const enroll = async (name: string) => {
    ok(
      await frameCall(
        platform.url,
        token,
        `/api/w/${workspace}/app.bb.machines/enroll`,
        { name, requestId: randomUUID() },
      ),
    );
  };
  await enroll("ada-mac-mini");
  await enroll("build-worker");
  let last = "";
  for (const [i, title] of [
    "Draft the API docs",
    "Check the release build",
    "Speed up the search index",
    "Measure machine startup",
    "Run the macOS checks",
    "Fix the flaky checkout test",
    "Restyle the shell like BB",
  ].entries()) {
    if (i === 5) await enroll("grace-desktop");
    const author = i % 2 ? teammate : agents;
    const text =
      i === 6
        ? "/tool box_list_apis {}"
        : i === 4
          ? "Review this change:\n```ts\nconst label = computer.name;\n```"
          : title;
    const made = await author("threads.create", {
      text,
      requestId: randomUUID(),
    });
    const until = Date.now() + 60_000;
    for (;;) {
      const state = await author("threads.state", { threadId: made.id });
      if (!state.busy && state.messages.at(-1)?.role === "assistant") break;
      if (Date.now() > until) throw new Error("Demo thread did not answer.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await author("threads.update", { threadId: made.id, title });
    if (i === 0) await author("threads.archive", { threadId: made.id });
    if (i === 2)
      await author("threads.pin", { threadId: made.id, pinned: true });
    if (i === 5) await agents("threads.markUnread", { threadId: made.id });
    last = made.id;
  }
  return {
    ada,
    approval,
    join: ok(await ada.call("POST", "/shell/invitations")).path,
    thread: last,
  };
}
