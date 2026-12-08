/** A disposable workspace for the shell pictures. People, content and statuses come from real member-scoped APIs; only fixture dates are backdated. */
import { readFileSync } from "node:fs";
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
  return startPlatform({
    apps: appsDir(app("machines"), helloApp),
    env: {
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
  const ada = new Person(platform.url);
  ok(
    await ada.signUp("Ada", "ada@example.com", { setup: platform.setupToken! }),
  );
  const invite = async () =>
    ok(await ada.call("POST", "/shell/invitations")).token;
  ok(
    await new Person(platform.url).signUp("Grace Hopper", "grace@example.com", {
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
  await enroll("grace-desktop");
  const now = Date.now();
  const ago = (minutes: number) => now - minutes * 60_000;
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
  };
}
