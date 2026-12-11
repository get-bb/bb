import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { isUndiciPausedParserFinishAssertion } from "../src/index.js";

const PAUSED_MESSAGE =
  "The expression evaluated to a falsy value:\n\n  assert(!this.paused)\n";

function assertionError(message: string, frames: string[]): Error {
  const error = Object.assign(new Error(message), { code: "ERR_ASSERTION" });
  error.name = "AssertionError";
  error.stack = [`AssertionError [ERR_ASSERTION]: ${message}`, ...frames].join(
    "\n",
  );
  return error;
}

const REPORTED_FRAMES = [
  "    at Parser.finish (node:internal/deps/undici/undici:7433:9)",
  "    at Socket.onHttpSocketEnd (node:internal/deps/undici/undici:7872:34)",
  "    at Socket.emit (node:events:526:24)",
  "    at endReadableNT (node:internal/streams/readable:1783:12)",
];

const PREDICATE_URL = new URL("../src/undici-paused-parser.ts", import.meta.url)
  .href;

const CONNECTION_CLOSE_SLOW_READER_SOURCE = `
const net = require("node:net");
const guarded = process.argv[1] === "guarded";
let contained = 0;
async function main() {
  if (guarded) {
    const { isUndiciPausedParserFinishAssertion } = await import(process.argv[2]);
    process.on("uncaughtException", (error) => {
      if (isUndiciPausedParserFinishAssertion(error)) {
        contained += 1;
        return;
      }
      process.stderr.write(String(error && error.stack) + "\\n");
      process.exit(1);
    });
  }
  const size = 1024 * 1024;
  const server = net.createServer((socket) => {
    socket.once("data", () => {
      socket.write("HTTP/1.1 200 OK\\r\\nConnection: close\\r\\nContent-Length: " + size + "\\r\\n\\r\\n");
      socket.end(Buffer.alloc(size, 97));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const reads = await Promise.all(Array.from({ length: 4 }, async () => {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/");
    const reader = response.body.getReader();
    let bytes = 0;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      const chunk = await reader.read();
      if (chunk.done) return bytes;
      bytes += chunk.value.length;
    }
  }));
  server.close();
  process.stdout.write(JSON.stringify({ complete: reads.every((bytes) => bytes === size), contained }));
}
main();
`;

async function runSlowReader(mode: "guarded" | "unguarded") {
  const child = spawn(
    process.execPath,
    ["-e", CONNECTION_CLOSE_SLOW_READER_SOURCE, mode, PREDICATE_URL],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  const [exitCode] = await once(child, "exit");
  return { exitCode, stdout, stderr };
}

describe("isUndiciPausedParserFinishAssertion", () => {
  it("matches the reported undici paused-parser assertion", () => {
    expect(
      isUndiciPausedParserFinishAssertion(
        assertionError(PAUSED_MESSAGE, REPORTED_FRAMES),
      ),
    ).toBe(true);
    expect(
      isUndiciPausedParserFinishAssertion(
        assertionError(PAUSED_MESSAGE, [
          "    at Parser.finish (/app/node_modules/undici/lib/dispatcher/client-h1.js:375:5)",
          "    at Socket.onHttpSocketEnd (/app/node_modules/undici/lib/dispatcher/client-h1.js:957:28)",
        ]),
      ),
    ).toBe(true);
  });

  it("leaves other assertions and errors fatal", () => {
    expect(
      isUndiciPausedParserFinishAssertion(
        assertionError(
          "The expression evaluated to a falsy value:\n\n  assert(this.ptr != null)\n",
          REPORTED_FRAMES,
        ),
      ),
    ).toBe(false);
    expect(
      isUndiciPausedParserFinishAssertion(
        assertionError(PAUSED_MESSAGE, [
          "    at Parser.finish (/app/src/my-parser.ts:10:3)",
        ]),
      ),
    ).toBe(false);
    expect(
      isUndiciPausedParserFinishAssertion(
        assertionError(PAUSED_MESSAGE, [
          "    at Parser.execute (node:internal/deps/undici/undici:7400:9)",
          ...REPORTED_FRAMES,
        ]),
      ),
    ).toBe(false);
    expect(
      isUndiciPausedParserFinishAssertion(
        Object.assign(new Error(PAUSED_MESSAGE), { code: "ERR_OTHER" }),
      ),
    ).toBe(false);
    expect(isUndiciPausedParserFinishAssertion(PAUSED_MESSAGE)).toBe(false);
    expect(isUndiciPausedParserFinishAssertion(undefined)).toBe(false);
  });

  it("contains the runtime's assertion so slow fetch readers still get the whole body", async () => {
    const [unguarded, guarded] = await Promise.all([
      runSlowReader("unguarded"),
      runSlowReader("guarded"),
    ]);

    expect(guarded.stderr).toBe("");
    expect(guarded.exitCode).toBe(0);
    const result: unknown = JSON.parse(guarded.stdout);
    expect(result).toMatchObject({ complete: true });

    const runtimeAsserts = unguarded.exitCode !== 0;
    if (runtimeAsserts) {
      expect(unguarded.stderr).toContain("assert(!this.paused)");
      expect(unguarded.stderr).toContain("at Parser.finish (");
      expect(result).toMatchObject({ contained: expect.any(Number) });
      expect((result as { contained: number }).contained).toBeGreaterThan(0);
    } else {
      expect(JSON.parse(unguarded.stdout)).toMatchObject({ complete: true });
    }
  });
});
