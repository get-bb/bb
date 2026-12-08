/**
 * A disposable workspace for the Machines restyle screenshots. All data goes through the
 * platform and apps' APIs. The sample computers speak the same pairing and hello protocol
 * as the daemon, so their names, platform, access and online status are real app state.
 *
 * After pnpm build: node --experimental-transform-types apps/machines/test/seed-restyle.ts --serve
 */
import { once } from "node:events";
import {
  appsDir,
  cleanUp,
  frameCall,
  Person,
  startPlatform,
  tempDir,
  waitUntil,
} from "../../../platform/test/platform.ts";
import { connectAs, fakeHello, machinesApp } from "./helpers.ts";
import type { Machine } from "../src/page/words.ts";

const computerSamples = {
  laptop: { name: "ada-macbook", platform: "darwin", home: "/Users/ada" },
  desktop: { name: "grace-desktop", platform: "linux", home: "/home/grace" },
  studio: { name: "studio-mac", platform: "darwin", home: "/Users/ada" },
};
type ComputerSample = (typeof computerSamples)[keyof typeof computerSamples];

export async function seedMachines() {
  const home = tempDir("restyle-home");
  const platform = await startPlatform({
    apps: appsDir(machinesApp),
    env: { HOME: home },
  });
  const sockets: Awaited<ReturnType<typeof connectAs>>["socket"][] = [];
  const close = async () => {
    for (const socket of sockets) socket.terminate();
    await cleanUp();
  };
  try {
    await platform.waitFor(/\[machines\] ready/, 60_000);
    const ada = new Person(platform.url);
    const signedUp = await ada.signUp("Ada Lovelace", "ada@example.com", {
      setup: platform.setupToken!,
    });
    if (signedUp.status !== 200) throw new Error("Could not create the owner.");
    async function invite(name: string, email: string) {
      const invitation = await ada.call("POST", "/shell/invitations");
      const member = new Person(platform.url);
      const joined = await member.signUp(name, email, {
        invitation: invitation.body.token,
      });
      if (joined.status !== 200) throw new Error(`Could not invite ${name}.`);
      return member;
    }
    const grace = await invite("Grace Hopper", "grace@example.com");
    const bea = await invite("Bea Johnson", "bea@example.com");
    const me = (await ada.call("GET", "/shell/me")).body;
    const workspace = me.workspace.id as string;
    const adaId = me.me.id as string;

    const machineClient = async (member: Person) => {
      const token = await member.frameToken("machines");
      return async (operation: string, input: unknown = {}) => {
        const answer = await frameCall(
          platform.url,
          token,
          `/api/w/${workspace}/app.bb.machines/${operation}`,
          input,
        );
        if (answer.status !== 200)
          throw new Error(
            `${operation} answered ${answer.status}: ${JSON.stringify(answer.body)}`,
          );
        return answer.body;
      };
    };
    const adaMachines = await machineClient(ada);
    const graceMachines = await machineClient(grace);
    const visible = async (): Promise<Machine[]> =>
      (await adaMachines("list")).machines;
    let server: Machine | undefined;
    await waitUntil(async () => {
      server = (await visible()).find((one) => one.server && one.online);
      return server !== undefined;
    }, 30_000);
    const shareServer = (shared: boolean) =>
      adaMachines("update", { machine: server!.id, shared });
    await shareServer(true);

    const open = `${platform.url}/open/machines`;
    const post = async (path: string, value: unknown) => {
      const answer = await fetch(`${open}/api/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value),
      });
      if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
      return answer.json();
    };
    const askToPair = async (computer: ComputerSample) =>
      (await post("computers/pair/start", {
        ...computer,
        hostname: computer.name,
      })) as {
        code: string;
        pollToken: string;
        verifyUrl: string;
      };
    const version = (await (await fetch(`${open}/api/daemon-version`)).json())
      .version;
    async function pair(computer: ComputerSample, member: typeof adaMachines) {
      const { code, pollToken } = await askToPair(computer);
      const machine: Machine = await member("pairing.confirm", { code });
      const { token } = await post("computers/pair/poll", { pollToken });
      const { socket } = await connectAs(open, token);
      sockets.push(socket);
      socket.send(
        JSON.stringify(
          fakeHello(computer.home, {
            platform: computer.platform,
            hostname: computer.name,
            version,
          }),
        ),
      );
      await waitUntil(async () => {
        const current: Machine = await member("get", { machine: machine.id });
        return current.online && current.home === computer.home;
      }, 30_000);
      return { machine, socket };
    }
    await pair(computerSamples.laptop, adaMachines);
    const desktop = await pair(computerSamples.desktop, graceMachines);
    await graceMachines("share", {
      machine: desktop.machine.id,
      member: adaId,
      shared: true,
    });
    await waitUntil(
      () =>
        visible().then((all) =>
          all.some((one) => one.id === desktop.machine.id),
        ),
      30_000,
    );
    desktop.socket.close();
    await waitUntil(
      () =>
        visible().then((all) =>
          all.some((one) => one.id === desktop.machine.id && !one.online),
        ),
      30_000,
    );

    const pairing = await askToPair(computerSamples.studio);
    return { platform, ada, bea, pairing, shareServer, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (import.meta.main && process.argv.includes("--serve")) {
  const seed = await seedMachines();
  console.log(
    `Open ${seed.platform.url}/a/machines/ and sign in as ada@example.com (correct horse).`,
  );
  console.log(`Pairing request: ${seed.pairing.verifyUrl}`);
  try {
    await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
  } finally {
    await seed.close();
  }
}
