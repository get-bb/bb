/**
 * The backend publishes nothing until the platform has asked for its health (main.ts's serving
 * gate), and never waits for good: a platform that never asks is published to all the same
 * after a few seconds, said in one line. The platform here is a stand-in that answers what a
 * backend asks of it, signs a caller as the platform does, and never asks for the backend's
 * health.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { waitUntil } from "../../../platform/test/platform.ts";
import { doCodeApp } from "./backend.ts";

const data = mkdtempSync(join(tmpdir(), "bbn-do-code-serving-"));
let platform: Server | undefined;
let backend: ChildProcess | undefined;
afterAll(async () => {
  backend?.kill("SIGKILL");
  platform?.closeAllConnections();
  platform?.close();
  rmSync(data, { recursive: true, force: true });
});

/** A free port on this machine, as the platform's tests find them. */
const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

test("a platform that never asks for the backend's health is published to after a few seconds, said in one line", async () => {
  const published: { topic?: string }[] = [];
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const kid = "stand-in";
  /** A caller token as the platform signs one, for Ada calling one operation. */
  const callerFor = (op: string) => {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const head = `${part({ alg: "EdDSA", kid })}.${part({
      sub: "mem_ada",
      name: "Ada",
      email: "ada@example.com",
      role: "owner",
      ws: "ws_stand_in",
      app: "do-code",
      via: "do-code",
      aud: "do-code",
      op: `app.bb.docode/${op}`,
      exp: Math.floor(Date.now() / 1000) + 60,
      jti: randomBytes(8).toString("hex"),
    })}`;
    return `${head}.${sign(null, Buffer.from(head), privateKey).toString("base64url")}`;
  };
  platform = createServer((request, response) => {
    const answer = (body: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const url = new URL(request.url ?? "/", "http://platform");
    if (url.pathname === "/bb/members") {
      return answer({
        members: [
          { id: "mem_ada", name: "Ada", email: "ada@example.com", role: "owner" },
          { id: "mem_bea", name: "Bea", email: "bea@example.com", role: "member" },
        ],
      });
    }
    if (url.pathname === "/jwks") {
      return answer({ keys: [{ ...publicKey.export({ format: "jwk" }), kid }] });
    }
    if (url.pathname === "/bb/members/removed") {
      return void setTimeout(() => answer({ removed: [], cursor: "0" }), 1000);
    }
    if (url.pathname === "/bb/publish" || url.pathname === "/bb/revoke") {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        if (url.pathname === "/bb/publish") published.push(JSON.parse(body));
        answer(url.pathname === "/bb/publish" ? { position: "p1" } : { ended: 0 });
      });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => platform!.listen(0, "127.0.0.1", resolve));
  const platformUrl = `http://127.0.0.1:${(platform.address() as AddressInfo).port}`;

  let output = "";
  const backendPort = await freePort();
  backend = spawn(
    process.execPath,
    ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", "src/main.ts"],
    {
      cwd: doCodeApp,
      env: {
        PATH: process.env["PATH"],
        HOME: data,
        PORT: String(backendPort),
        BB_APP: "do-code",
        BB_APP_TOKEN: "stand-in",
        BB_PLATFORM_URL: platformUrl,
        BB_JWKS_URL: `${platformUrl}/jwks`,
        BB_OPEN_URL: platformUrl,
        BB_DATA_DIR: join(data, "app"),
        BB_WORKSPACE: "ws_stand_in",
        OPENROUTER_API_KEY: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  backend.stdout!.on("data", (chunk) => (output += chunk));
  backend.stderr!.on("data", (chunk) => (output += chunk));

  // Ada starts a thread, as the platform would pass her call on: its topic says `reread` first.
  const port = backendPort;
  // Listening: asked anything but its health, which is what this platform never asks.
  await waitUntil(
    () =>
      fetch(`http://127.0.0.1:${port}/listening`).then(
        () => true,
        () => false,
      ),
    60_000,
  );
  const created = await fetch(`http://127.0.0.1:${port}/bb/op/threads.create`, {
    method: "POST",
    headers: { "content-type": "application/json", "bb-caller": callerFor("threads.create") },
    body: JSON.stringify({ requestId: "r-serving" }),
  });
  expect(created.status).toBe(200);
  await waitUntil(() => published.some((one) => one.topic === "thread"), 60_000).catch(() => {
    throw new Error(`Nothing was published. The backend said:\n${output}`);
  });
  expect(output).toContain("No health check from the platform in 5 s: publishing anyway.");
});
