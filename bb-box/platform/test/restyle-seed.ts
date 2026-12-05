/** A disposable workspace for the shell pictures. People, content and statuses come from real member-scoped APIs; only fixture dates are backdated. */
import { readFileSync, writeFileSync } from "node:fs";
import { startDaemon } from "../../apps/machines/test/helpers.ts";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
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
  const stall = join(tempDir("restyle-echo"), "hold");
  writeFileSync(stall, "");
  return startPlatform({
    apps: appsDir(app("agents"), app("machines"), helloApp),
    env: {
      OPENROUTER_API_KEY: "",
      AGENTS_ECHO_STALL_WHILE: stall,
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
    return ok(
      await frameCall(
        platform.url,
        token,
        `/api/w/${workspace}/app.bb.machines/enroll`,
        { name, requestId: randomUUID() },
      ),
    );
  };
  const laptop = await enroll("ada-mac-mini");
  startDaemon(laptop.server, laptop.token);
  const ids: string[] = [];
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
    const author = i % 2 && i !== 5 ? teammate : agents;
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
    if (i >= 4) {
      await author("threads.send", {
        threadId: made.id,
        requestId: randomUUID(),
        text:
          i === 5
            ? '/tool ask_user {"question":"Which checkout should I test first?","options":["macOS","Linux"]}'
            : "Run the checks and show the diff.\n/stall",
      });
      const until = Date.now() + 30000;
      while (true) {
        const state = await author("threads.state", { threadId: made.id });
        if (
          i === 5
            ? state.requests.length > 0
            : state.busy && state.messages.at(-1)?.role === "assistant"
        )
          break;
        if (Date.now() > until)
          throw new Error(
            "Expected a working turn or pending question: " + title,
          );
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    ids.push(made.id);
    last = made.id;
  }
  // No public API accepts a forged change time. Backdate only these disposable directory
  // rows, after the live turns reached the states above; do not fake a provider response.
  const now = Date.now();
  const ago = (minutes: number) => now - minutes * 60_000;
  const threads = new DatabaseSync(
    join(platform.dataDir, "apps/agents/app.sqlite"),
  );
  try {
    const update = threads.prepare(
      "UPDATE agents_threads SET created_at=?, updated_at=? WHERE id=?",
    );
    ids.forEach((id, i) =>
      update.run(
        ago(12 * 1440),
        ago([10 * 1440, 6 * 1440, 4 * 1440, 3 * 1440, 1440, 6, 2][i]!),
        id,
      ),
    );
  } finally {
    threads.close();
  }
  const machines = new DatabaseSync(
    join(platform.dataDir, "apps/machines/machines.sqlite"),
  );
  try {
    machines
      .prepare(
        "UPDATE machine SET created_at=?, changed_at=CASE WHEN name='grace-desktop' THEN ? ELSE ? END",
      )
      .run(ago(12 * 1440), ago(120), ago(8 * 1440));
  } finally {
    machines.close();
  }
  return {
    ada,
    seededAt: now,
    approval,
    join: ok(await ada.call("POST", "/shell/invitations")).path,
    thread: last,
  };
}
