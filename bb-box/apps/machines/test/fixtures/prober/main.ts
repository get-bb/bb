/**
 * The prober fixture's backend (api.ts): calls Machines through the platform as another app
 * would, for the member who called it or as itself; measures what a call costs; and runs Do
 * Code's own adapter and masker against a computer.
 */
import { BbError, call, serve } from "@bb-box/app-kit";
import { withCredentials } from "../../../../../do-code/plugins/machines/credentialed.ts";
import { masker } from "../../../../../do-code/plugins/credentials/mask.ts";
import { machineSandbox } from "../../../../do-code/src/machines.ts";
import { machinesApi } from "../../../src/api.ts";
import { proberApi } from "./api.ts";

const api = proberApi(`test.bb.${process.env["BB_APP"]}`);

const ms = (start: bigint) => Number(process.hrtime.bigint() - start) / 1e6;
const sleep = (wait: number) =>
  new Promise((resolve) => setTimeout(resolve, wait));
const summary = (times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
  return {
    n: sorted.length,
    median: Math.round(at(0.5) * 100) / 100,
    p95: Math.round(at(0.95) * 100) / 100,
  };
};

serve(api, {
  call: async ({ op, input, asItself }, caller) => {
    try {
      const output = await call(
        machinesApi,
        op as never,
        JSON.parse(input) as never,
        asItself ? {} : { member: caller.id },
      );
      return { answer: JSON.stringify({ output }) };
    } catch (error) {
      if (!(error instanceof BbError)) throw error;
      return {
        answer: JSON.stringify({
          error: { name: error.name, message: error.message },
        }),
      };
    }
  },

  measure: async ({ machine, quiet, held }, caller) => {
    const member = caller.id;
    const timed = async (op: string, input: unknown) => {
      const start = process.hrtime.bigint();
      await call(
        machinesApi,
        op as never,
        { machine, ...(input as object) } as never,
        { member },
      );
      return ms(start);
    };
    const { home } = await call(machinesApi, "get", { machine }, { member });
    const report: Record<string, unknown> = {};
    // Warm: one after another, the connections kept alive.
    const stat: number[] = [];
    for (let i = 0; i < 300; i++)
      stat.push(await timed("files.stat", { path: home }));
    report["files.stat, warm"] = summary(stat.slice(20));
    const read: number[] = [];
    for (let i = 0; i < 100; i++)
      read.push(await timed("files.read", { path: `${home}/probe.txt` }));
    report["files.read 1 KB, warm"] = summary(read.slice(10));
    const run: number[] = [];
    for (let i = 0; i < 100; i++) {
      run.push(
        await timed("exec.start", {
          run: `true-${i}`,
          command: "true",
          waitMs: 25_000,
        }),
      );
    }
    report["exec.start `true`, warm"] = summary(run.slice(10));
    const job: number[] = [];
    for (let i = 0; i < 50; i++) {
      job.push(
        await timed("jobs.start", {
          scope: "measure",
          id: `j${Date.now()}-${i}`,
          command: "true",
          lifeMs: 60_000,
          waitMs: 25_000,
          removeUnder: { bytes: 1000, lines: 10 },
        }),
      );
    }
    report["jobs.start `true` to its end, warm"] = summary(job.slice(5));
    // Cold: after a quiet spell, past the keep-alive of every connection on the way.
    const cold: number[] = [];
    for (let i = 0; i < quiet; i++) {
      await sleep(5_500);
      cold.push(await timed("files.stat", { path: home }));
    }
    report["files.stat, cold (after 5.5 s quiet)"] = summary(cold);
    // With polls held open: runs that wait their whole 25 s, while the calls go on.
    const holding = Array.from({ length: held }, (_, i) =>
      call(
        machinesApi,
        "exec.start",
        { machine, run: `held-${i}`, command: "sleep 20", waitMs: 25_000 },
        { member },
      ).catch(() => undefined),
    );
    await sleep(500);
    const busy: number[] = [];
    for (let i = 0; i < 200; i++)
      busy.push(await timed("files.stat", { path: home }));
    report[`files.stat, warm, with ${held} polls held open`] = summary(
      busy.slice(10),
    );
    for (let i = 0; i < held; i++) {
      await call(
        machinesApi,
        "exec.cancel",
        { machine, run: `held-${i}` },
        { member },
      );
    }
    await Promise.all(holding);
    // Through Do Code's adapter: a tool's `read` (stat, then read), `write`, and `exec`.
    const sandbox = machineSandbox({
      machine,
      home: home!,
      member: async () => member,
    });
    const adapter = async (work: () => Promise<unknown>) => {
      const times: number[] = [];
      for (let i = 0; i < 60; i++) {
        const start = process.hrtime.bigint();
        await work();
        times.push(ms(start));
      }
      return summary(times.slice(10));
    };
    report["adapter: stat + readFile (a read)"] = await adapter(async () => {
      await sandbox.fs.stat(`${home}/probe.txt`);
      await sandbox.fs.readFile(`${home}/probe.txt`);
    });
    report["adapter: writeFile"] = await adapter(() =>
      sandbox.fs.writeFile(
        `${home}/probe-out.txt`,
        new TextEncoder().encode("x".repeat(1000)),
      ),
    );
    report["adapter: exec `true`"] = await adapter(() => sandbox.exec("true"));
    return { report: JSON.stringify(report) };
  },

  mask: async ({ machine, home, value }, caller) => {
    const adapted = machineSandbox({
      machine,
      home,
      member: async () => caller.id,
    });
    // What each poll brought, before the masker.
    const polls: string[] = [];
    const bare = {
      ...adapted,
      jobs: (scope: string) => {
        const inner = adapted.jobs!(scope);
        return {
          ...inner,
          start: (
            job: Parameters<typeof inner.start>[0],
            follow: Parameters<typeof inner.start>[1],
          ) =>
            inner.start(job, {
              ...follow,
              onOutput: (text) => {
                polls.push(text);
                follow.onOutput?.(text);
              },
            }),
        };
      },
    };
    const mask = masker([{ name: "TOKEN", value }]);
    const sandbox = withCredentials(bare, {
      give: async () => ({ env: {}, files: [] }),
      mask: async () => mask,
      written: { get: async () => ({}), set: async () => {} },
      chmod: true,
      warn: () => {},
    });
    const half = Math.floor(value.length / 2);
    const chunks: string[] = [];
    const followed = await sandbox.jobs!("mask").start(
      {
        id: `mask${Date.now()}`,
        command: `printf %s '${value.slice(0, half)}'; sleep 2; printf '%s\\n' '${value.slice(half)}'`,
        lifeMs: 60_000,
      },
      { waitMs: 20_000, onOutput: (text) => chunks.push(text) },
    );
    return { output: followed.output, chunks, polls };
  },
});
