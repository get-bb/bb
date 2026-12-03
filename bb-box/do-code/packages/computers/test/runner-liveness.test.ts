import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { DaemonCore } from "../src/daemon-core.ts";
import { LinkCore } from "../src/link-core.ts";
import { nodeDaemonIO } from "../src/node-io.ts";
import { computerSandbox } from "../src/sandbox.ts";

it("sends no exec or job wait that was stopped before it began", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const sandbox = computerSandbox({
    id: "test",
    home: "/tmp",
    link: {
      async fetch() {
        calls++;
        throw new Error("must not send");
      },
    } as never,
  });
  await expect(sandbox.exec("true", { signal: controller.signal })).rejects.toThrow(
    "Command was aborted",
  );
  await expect(
    sandbox.jobs!("test").follow("job", { from: 0, waitMs: 60_000, signal: controller.signal }),
  ).rejects.toThrow("Command was aborted");
  expect(calls).toBe(0);
});

it.each(["exec", "follow"])("ends a stopped %s wait even when the link is stuck", async (kind) => {
  const controller = new AbortController();
  const paths: string[] = [];
  const answer = Promise.withResolvers<Response>();
  const sandbox = computerSandbox({
    id: "test",
    home: "/tmp",
    link: {
      fetch(request: Request) {
        paths.push(new URL(request.url).pathname);
        return request.url.endsWith("/cancel")
          ? Promise.resolve(Response.json({ ok: true }))
          : answer.promise;
      },
    } as never,
  });
  const pending =
    kind === "exec"
      ? sandbox.exec("sleep 30", { signal: controller.signal })
      : sandbox.jobs!("test").follow("job", {
          from: 0,
          waitMs: 60_000,
          signal: controller.signal,
        });
  const rejected = expect(pending).rejects.toThrow("Command was aborted");
  controller.abort();
  await rejected;
  // Following a background job stops only the wait, never the job.
  expect(paths).toEqual(kind === "exec" ? ["/exec", "/cancel"] : ["/job"]);
  answer.resolve(
    Response.json(kind === "exec" ? { stdout: "", stderr: "", exitCode: 0 } : { value: {} }),
  );
});

it("keeps an exec from starting when its cancel arrives first", async () => {
  const frames: string[] = [];
  const link = new LinkCore((frame) => {
    frames.push(JSON.parse(frame).t);
    return true;
  });
  link.cancel("request-id");
  await expect(link.exec("must not run", { requestId: "request-id" })).rejects.toMatchObject({
    code: "aborted",
  });
  expect(frames).toEqual(["exec_cancel"]);
  expect(link.pendingCount).toBe(0);
});

it("cancels only execs, not other requests on the same link", async () => {
  const ids: string[] = [];
  const link = new LinkCore((frame) => {
    ids.push(JSON.parse(frame).id);
    return true;
  });
  const reading = link.readFile("/tmp/x");
  void reading.catch(() => {});
  link.cancel(ids[0]!);
  expect(link.pendingCount).toBe(1);
});

it("kills a running daemon exec and frees the daemon when it is cancelled", async () => {
  const home = await mkdtemp(join(tmpdir(), "dc-cancel-"));
  const io = nodeDaemonIO({ home, audit() {}, shell: "sh" });
  const link: LinkCore = new LinkCore((frame) => {
    daemon.onFrame(frame);
    return true;
  });
  const daemon: DaemonCore = new DaemonCore(io, (frame) => {
    link.onFrame(frame);
    return true;
  });
  try {
    const pending = link.exec("sleep 30", { requestId: "cancel-me" });
    const rejected = expect(pending).rejects.toMatchObject({ code: "aborted" });
    expect(daemon.busy).toBe(true);
    link.cancel("cancel-me");
    await rejected;
    await expect.poll(() => daemon.busy).toBe(false);
    expect(link.pendingCount).toBe(0);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("ends at the host's deadline even when sending the cancel throws", async () => {
  const link = new LinkCore(
    (frame) => {
      if (JSON.parse(frame).t === "exec_cancel") throw new Error("socket closed");
      return true;
    },
    { execGraceMs: 5 },
  );
  await expect(link.exec("hang", { timeoutMs: 5 })).rejects.toMatchObject({ code: "timeout" });
  expect(link.pendingCount).toBe(0);
});

it("tells the daemon to stop a command whose host deadline passed", async () => {
  const frames: string[] = [];
  const link = new LinkCore(
    (frame) => {
      frames.push(JSON.parse(frame).t);
      return true;
    },
    { execGraceMs: 5 },
  );
  await expect(link.exec("hang", { timeoutMs: 5 })).rejects.toMatchObject({ code: "timeout" });
  expect(frames).toEqual(["exec", "exec_cancel"]);
});

it("starts no daemon exec that was stopped already", async () => {
  const controller = new AbortController();
  controller.abort();
  const io = nodeDaemonIO({ home: "/tmp", shell: "/does/not/exist", audit() {} });
  expect(
    await io.exec("must not run", { env: {}, timeoutMs: 1000, signal: controller.signal }),
  ).toMatchObject({ exitCode: 130 });
});

it.skipIf(process.platform !== "linux")(
  "ends at its deadline though a child that escaped keeps its output open",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "dc-escaped-"));
    const file = join(home, "pid");
    let pid = 0;
    try {
      const io = nodeDaemonIO({ home, shell: "/bin/sh", audit() {} });
      const result = io.exec("setsid -f sh -c 'echo $$ > \"$PID_FILE\"; exec sleep 30' &", {
        env: { PID_FILE: file },
        timeoutMs: 200,
      });
      await expect
        .poll(async () => {
          pid = Number(await readFile(file, "utf8").catch(() => ""));
          return pid > 0;
        })
        .toBe(true);
      const outcome = await Promise.race([result, delay(1500).then(() => "stuck" as const)]);
      expect(outcome).toMatchObject({ exitCode: 124 });
    } finally {
      if (pid > 0)
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
      await rm(home, { recursive: true, force: true });
    }
  },
);
