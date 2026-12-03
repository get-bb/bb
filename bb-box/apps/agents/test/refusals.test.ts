/**
 * The three refusals of docs/slice-1.md, on the Agents backend and the Agents UI.
 *
 * Agents grants both of its permissions to every member and has no private operation, so two of
 * the refusals could not happen with its catalog as it is. The platform here reads a copy of it
 * with one change each: `write` is granted only to the owner, and a private operation,
 * `threads.purge`, is added. The backend is the real one, and its code has no `threads.purge`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  frameCall,
  type Person,
  raw,
  type Running,
  tempDir,
  withTwo,
} from "../../../platform/test/platform.ts";
import { agentsApp, echoEnv, requestId } from "./helpers.ts";

const uiApp = fileURLToPath(new URL("../../agents-ui", import.meta.url));

/** Agents as installed, but for its catalog: `write` for the owner only, and one private op. */
const stricterAgents = () => {
  const dir = join(tempDir("stricter"), "agents");
  mkdirSync(dir);
  const manifest = JSON.parse(readFileSync(join(agentsApp, "app.json"), "utf8"));
  const main = JSON.stringify(join(agentsApp, "src/main.ts"));
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({ ...manifest, backend: { start: `node ${main}` } }),
  );
  const catalog = JSON.parse(readFileSync(join(agentsApp, "api.json"), "utf8"));
  catalog.permissions.write.grantedTo = "owner";
  catalog.operations["threads.purge"] = {
    ...catalog.operations["threads.get"],
    kind: "mutation",
    visibility: "private",
    permission: "write",
  };
  writeFileSync(join(dir, "api.json"), JSON.stringify(catalog));
  return dir;
};

let platform: Running;
let ada: Person;
let bea: Person;
let ws: string;
let backendPort: number;
const ui: Record<string, string> = {};

beforeAll(async () => {
  ({
    platform,
    ada,
    bea,
    workspace: ws,
  } = await withTwo({
    apps: appsDir(stricterAgents(), uiApp),
    env: echoEnv,
  }));
  backendPort = Number((await platform.waitFor(/\[agents\] ready on 127\.0\.0\.1:(\d+)/))[1]);
  ui["ada"] = await ada.frameToken("agents-ui");
  ui["bea"] = await bea.frameToken("agents-ui");
});
afterAll(cleanUp);

/** A call from the Agents UI's frame. */
const call = (who: "ada" | "bea", op: string, input: unknown) =>
  frameCall(platform.url, ui[who], `/api/w/${ws}/app.bb.agents/${op}`, input);

describe("the three refusals of slice 1", () => {
  test("refusal 1: a request sent straight to the Agents backend, without the platform's signed identity, is refused by the backend", async () => {
    const body = JSON.stringify({});
    const headers = { "content-type": "application/json" };
    const bare = await raw(backendPort, "POST", "/bb/op/threads.list", headers, body);
    expect(bare.status).toBe(401);
    // A frame token is the platform's too, but not a caller token for this backend.
    const forged = await raw(
      backendPort,
      "POST",
      "/bb/op/threads.list",
      { ...headers, "bb-caller": ui["ada"]! },
      body,
    );
    expect(forged.status).toBe(401);
    // Through the platform, the same call works.
    expect((await call("ada", "threads.list", {})).status).toBe(200);
  });

  test("refusal 2: a call to an operation whose permission the caller lacks is refused by the platform, and the backend never sees it", async () => {
    const thread = await call("ada", "threads.create", { title: "Plans", requestId: requestId() });
    expect(thread.status).toBe(200);
    const id = thread.body.id;
    for (const [op, input] of [
      ["messages.send", { thread: id, text: "From Bea", requestId: requestId() }],
      ["threads.create", { title: "Bea's", requestId: requestId() }],
    ] as const) {
      const refused = await call("bea", op, input);
      expect(refused.status, op).toBe(403);
      expect(refused.body.error, op).toEqual({
        name: "Forbidden",
        message: 'You need "Start threads and send messages" for this.',
        from: "platform",
      });
    }
    // Had the backend seen either, it would hold a message or a second thread.
    expect((await call("bea", "threads.get", { thread: id })).body.messages).toBe(0);
    const { threads } = (await call("bea", "threads.list", {})).body;
    expect(threads.map((t: { title: string }) => t.title)).toEqual(["Plans"]);
    // Reading is still Bea's.
    expect((await call("bea", "messages.list", { thread: id })).status).toBe(200);
  });

  test("refusal 3: the Agents UI cannot call an Agents operation that is not in the public API", async () => {
    // A private operation of Agents: refused by the platform, for the owner too.
    const thread = await call("ada", "threads.create", { requestId: requestId() });
    const purge = await call("ada", "threads.purge", { thread: thread.body.id });
    expect(purge.status).toBe(403);
    expect(purge.body.error).toEqual({
      name: "Forbidden",
      message: "app.bb.agents/threads.purge is private to Agents.",
      from: "platform",
    });
    // An operation that is in no catalog.
    const unknown = await call("ada", "messages.delete", { thread: thread.body.id });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toMatchObject({ name: "UnknownOperation", from: "platform" });
    // What the UI may call, it can.
    expect((await call("ada", "threads.get", { thread: thread.body.id })).status).toBe(200);
  });
});
