import { describe, expect, it } from "vitest";
import {
  DAYTONA_DAEMON_LOG,
  type DaytonaLinkSandboxLike,
  daytonaLink,
  detachedBoot,
} from "../src/daytona/index.ts";

const boot = {
  command: 'curl -fsSL "$DOCODE_SERVER/daemon.js" -o d.cjs && exec node d.cjs',
  env: { DOCODE_SERVER: "https://code.example.com", DOCODE_ENROLL_TOKEN: "docodee_it's" },
};

/** As much of Daytona as the connector calls, keeping what it was asked. */
function fakeDaytona(options: { bootExit?: number; activity?: () => Promise<void> } = {}) {
  const sandboxes = new Map<string, DaytonaLinkSandboxLike & { ran: string[] }>();
  const calls: string[] = [];
  const notFound = () => Object.assign(new Error("not found"), { statusCode: 404 });
  const client = async () => ({
    get: async (id: string) => sandboxes.get(id) ?? Promise.reject(notFound()),
    create: async (params: Record<string, unknown>) => {
      calls.push(`create ${JSON.stringify(params)}`);
      const sandbox = {
        id: `dt-${sandboxes.size + 1}`,
        state: "started",
        ran: [] as string[],
        autoStopInterval: params.autoStopInterval as number,
        refreshActivity: async () => {
          calls.push(`activity ${sandbox.id}`);
          await options.activity?.();
        },
        setAutostopInterval: async (minutes: number) => {
          calls.push(`interval ${sandbox.id} ${minutes}`);
          sandbox.autoStopInterval = minutes;
        },
        process: {
          executeCommand: async (command: string) => {
            sandbox.ran.push(command);
            return { exitCode: options.bootExit ?? 0, result: "no node here" };
          },
        },
      };
      sandboxes.set(sandbox.id, sandbox);
      return sandbox;
    },
    start: async (sandbox: DaytonaLinkSandboxLike) => {
      calls.push(`start ${sandbox.id}`);
      sandbox.state = "started";
    },
    stop: async (sandbox: DaytonaLinkSandboxLike) => {
      calls.push(`stop ${sandbox.id}`);
      sandbox.state = "stopped";
    },
    delete: async (sandbox: DaytonaLinkSandboxLike) => {
      calls.push(`delete ${sandbox.id}`);
      sandboxes.delete(sandbox.id!);
    },
  });
  return { client, sandboxes, calls };
}

describe("Daytona with the daemon in it", () => {
  it("starts the daemon detached, with its environment quoted and nothing left waiting", () => {
    expect(detachedBoot(boot)).toBe(
      `DOCODE_SERVER='https://code.example.com' DOCODE_ENROLL_TOKEN='docodee_it'\\''s' nohup sh -c 'curl -fsSL "$DOCODE_SERVER/daemon.js" -o d.cjs && exec node d.cjs' > ${DAYTONA_DAEMON_LOG} 2>&1 < /dev/null &`,
    );
  });

  it("names each step of making one and of starting one again as it finishes", async () => {
    const fake = fakeDaytona();
    const link = daytonaLink({ apiKey: "k", client: fake.client });
    const made: string[] = [];
    const { externalId } = await link.create({ name: "box", boot, lap: (step) => made.push(step) });
    expect(made).toEqual(["client", "create", "boot"]);
    await link.stop(externalId);
    const again: string[] = [];
    await link.start(externalId, boot, (step) => again.push(step));
    expect(again).toEqual(["find", "start", "boot"]);
  });

  it("asks again for a start that Daytona refuses while it finishes the stop before it", async () => {
    const fake = fakeDaytona();
    const inner = await fake.client();
    let refusals = 2;
    const link = daytonaLink({
      apiKey: "k",
      client: async () => ({
        ...inner,
        start: async (sandbox) => {
          if (refusals-- > 0) throw new Error("Sandbox state change in progress");
          await inner.start(sandbox);
        },
      }),
    });
    const { externalId } = await link.create({ name: "box", boot });
    await link.stop(externalId);
    await link.start(externalId, boot);
    expect(await link.status(externalId)).toBe("running");
    expect(fake.sandboxes.get(externalId)!.ran).toHaveLength(2);
    // Any other refusal is said at once.
    await link.stop(externalId);
    const broken = daytonaLink({
      apiKey: "k",
      client: async () => ({ ...inner, start: () => Promise.reject(new Error("out of quota")) }),
    });
    await expect(broken.start(externalId, boot)).rejects.toThrow("out of quota");
  });

  it("gives up on a Daytona that does not answer, and deletes the sandbox when it comes after all", async () => {
    const fake = fakeDaytona();
    const inner = await fake.client();
    // Daytona takes the request and answers long after anyone would wait for it.
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const silent = daytonaLink({
      apiKey: "k",
      waitMs: 50,
      client: async () => ({
        ...inner,
        create: async (params) => {
          await answered;
          return inner.create(params);
        },
      }),
    });
    const began = Date.now();
    await expect(silent.create({ name: "box", boot })).rejects.toThrow(
      "Daytona did not make a sandbox within",
    );
    expect(Date.now() - began).toBeLessThan(2_000);
    answer();
    await expect.poll(() => fake.calls.some((call) => call.startsWith("delete"))).toBe(true);
    expect(fake.sandboxes.size).toBe(0);

    // The command that starts the daemon never returning is given up on as well, and the
    // sandbox it was for is deleted.
    const hung = daytonaLink({
      apiKey: "k",
      waitMs: 50,
      client: async () => ({
        ...inner,
        create: async (params) => {
          const sandbox = await inner.create(params);
          sandbox.process.executeCommand = () => new Promise(() => {});
          return sandbox;
        },
      }),
    });
    await expect(hung.create({ name: "box", boot })).rejects.toThrow(
      "Daytona did not run the command that starts the daemon within",
    );
    expect(fake.sandboxes.size).toBe(0);
  });

  it("makes a sandbox, boots the daemon in it, and knows it by Daytona's id", async () => {
    const fake = fakeDaytona();
    const daytona = daytonaLink({ apiKey: "k", image: "node:22", client: fake.client });
    const { externalId } = await daytona.create({ name: "sandbox-abc", boot });
    expect(externalId).toBe("dt-1");
    expect(fake.calls[0]).toContain('"name":"sandbox-abc"');
    expect(fake.calls[0]).toContain('"image":"node:22"');
    expect(fake.sandboxes.get("dt-1")!.ran).toEqual([detachedBoot(boot)]);
    expect(await daytona.status("dt-1")).toBe("running");
  });

  it("deletes a sandbox whose daemon could not be started, and says why", async () => {
    const fake = fakeDaytona({ bootExit: 127 });
    const daytona = daytonaLink({ apiKey: "k", client: fake.client });
    await expect(daytona.create({ name: "sandbox-abc", boot })).rejects.toThrow("no node here");
    expect(fake.sandboxes.size).toBe(0);
  });

  it("makes a sandbox that Daytona stops after half an hour without word, or after the minutes it was told", async () => {
    const fake = fakeDaytona();
    await daytonaLink({ apiKey: "k", client: fake.client }).create({ name: "one", boot });
    expect(JSON.parse(fake.calls[0]!.slice("create ".length))).toMatchObject({
      autoStopInterval: 30,
      autoDeleteInterval: -1,
    });
    await daytonaLink({ apiKey: "k", autoStopMinutes: 45, client: fake.client }).create({
      name: "two",
      boot,
    });
    expect(JSON.parse(fake.calls[1]!.slice("create ".length))).toMatchObject({
      autoStopInterval: 45,
    });
  });

  it("tells Daytona that a running sandbox is in use, and leaves a stopped or missing one alone", async () => {
    const fake = fakeDaytona();
    const daytona = daytonaLink({ apiKey: "k", client: fake.client });
    const { externalId } = await daytona.create({ name: "box", boot });
    fake.calls.length = 0;
    await daytona.used(externalId);
    // Nothing through the toolbox, nothing started: its last activity is set, and that is all.
    expect(fake.calls).toEqual([`activity ${externalId}`]);
    expect(fake.sandboxes.get(externalId)!.ran).toEqual([detachedBoot(boot)]);

    await daytona.stop(externalId);
    fake.calls.length = 0;
    await daytona.used(externalId);
    expect(fake.calls).toEqual([]);
    expect(await daytona.status(externalId)).toBe("stopped");
    await daytona.used("dt-none");
    expect(fake.calls).toEqual([]);
  });

  it("gives a sandbox made with another interval the one in force, the first time it is used", async () => {
    const fake = fakeDaytona();
    // As a version before this one made it: Daytona's own quarter of an hour.
    const { externalId } = await daytonaLink({
      apiKey: "k",
      autoStopMinutes: 15,
      client: fake.client,
    }).create({ name: "old", boot });
    const daytona = daytonaLink({ apiKey: "k", client: fake.client });
    fake.calls.length = 0;
    await daytona.used(externalId);
    await daytona.used(externalId);
    expect(fake.calls).toEqual([
      `interval ${externalId} 30`,
      `activity ${externalId}`,
      `activity ${externalId}`,
    ]);
  });

  it("gives up on a Daytona that does not take word of use, in a sentence", async () => {
    const fake = fakeDaytona({ activity: () => new Promise(() => {}) });
    const daytona = daytonaLink({ apiKey: "k", client: fake.client, waitMs: 40 });
    const { externalId } = await daytona.create({ name: "box", boot });
    await expect(daytona.used(externalId)).rejects.toThrow(
      "Daytona did not take word that the sandbox is in use within 0 seconds",
    );
  });

  it("stops, starts with a fresh boot, and destroys, and calls one that is gone missing", async () => {
    const fake = fakeDaytona();
    const daytona = daytonaLink({ apiKey: "k", client: fake.client });
    const { externalId } = await daytona.create({ name: "sandbox-abc", boot });
    await daytona.stop(externalId);
    expect(await daytona.status(externalId)).toBe("stopped");
    // Stopping what is stopped asks nothing of Daytona.
    await daytona.stop(externalId);
    expect(fake.calls.filter((call) => call.startsWith("stop"))).toHaveLength(1);

    const fresh = { ...boot, env: { ...boot.env, DOCODE_ENROLL_TOKEN: "docodee_second" } };
    await daytona.start(externalId, fresh);
    expect(await daytona.status(externalId)).toBe("running");
    expect(fake.sandboxes.get(externalId)!.ran.at(-1)).toBe(detachedBoot(fresh));

    await daytona.destroy(externalId);
    expect(await daytona.status(externalId)).toBe("missing");
    await daytona.destroy(externalId);
    await expect(daytona.start(externalId, boot)).rejects.toThrow("no longer has this machine");
  });
});
