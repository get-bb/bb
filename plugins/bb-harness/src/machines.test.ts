import { describe, expect, it } from "vitest";
import {
  createMachines,
  NO_MACHINES_TEXT,
  type MachineRecord,
} from "./machines.js";

function record(id: string, name: string, status = "connected"): MachineRecord {
  return { id, name, status, maxPermissionMode: "full" };
}

describe("resolving the machine a tool call names", () => {
  it("finds a machine by its id or by its name in any case", async () => {
    const machines = createMachines(async () => [
      record("host_1", "bee"),
      record("host_2", "Omarchy"),
    ]);
    expect(await machines.resolve("host_2", undefined)).toMatchObject({
      id: "host_2",
    });
    expect(await machines.resolve(" BEE ", undefined)).toMatchObject({
      id: "host_1",
    });
    expect(await machines.resolve("omarchy", undefined)).toMatchObject({
      id: "host_2",
    });
  });

  it("says which machines there are when the name matches none", async () => {
    const machines = createMachines(async () => [
      record("host_1", "bee"),
      record("host_2", "asus", "disconnected"),
    ]);
    await expect(machines.resolve("mac", undefined)).rejects.toThrow(
      'There is no machine "mac". The machines are: bee (id host_1, online), asus (id host_2, offline).',
    );
  });

  it("says so when no machine is enrolled", async () => {
    const machines = createMachines(async () => []);
    expect(await machines.listFor(undefined)).toEqual({
      shown: [],
      hidden: 0,
    });
    await expect(machines.resolve("bee", undefined)).rejects.toThrow(
      `There is no machine "bee". ${NO_MACHINES_TEXT}`,
    );
  });

  it("lists and names lasting machines and the thread's own sandboxes, counts the rest, and still finds any by id or name", async () => {
    const sandbox = (id: string, owner: string | null): MachineRecord => ({
      ...record(id, `sandbox ${id}`),
      type: "ephemeral",
      ownerThreadId: owner,
    });
    const machines = createMachines(async () => [
      record("host_1", "bee"),
      sandbox("mine", "thr_1"),
      ...Array.from({ length: 500 }, (_, index) =>
        sandbox(`other_${index}`, index % 2 === 0 ? "thr_2" : null),
      ),
      { ...sandbox("same", "thr_2"), name: "bee" },
    ]);
    const { shown, hidden } = await machines.listFor("thr_1");
    expect(shown.map(({ id }) => id)).toEqual(["host_1", "mine"]);
    expect(hidden).toBe(501);
    expect((await machines.listFor(undefined)).hidden).toBe(502);
    await expect(machines.resolve("mac", "thr_1")).rejects.toThrow(
      'There is no machine "mac". The machines are: bee (id host_1, online), sandbox mine (id mine, online). 501 sandboxes this thread did not make are not listed; they can still be named.',
    );
    expect(await machines.resolve("other_7", "thr_1")).toMatchObject({
      id: "other_7",
    });
    expect(await machines.resolve("sandbox other_8", "thr_1")).toMatchObject({
      id: "other_8",
    });
    expect(await machines.resolve("bee", "thr_1")).toMatchObject({
      id: "host_1",
    });
  });

  it("refuses an offline machine and a name two machines share", async () => {
    const machines = createMachines(async () => [
      record("host_1", "bee"),
      record("host_2", "bee"),
      record("host_3", "asus", "disconnected"),
    ]);
    await expect(machines.resolve("asus", undefined)).rejects.toThrow(
      'The machine "asus" is offline, so nothing can run on it now.',
    );
    await expect(machines.resolve("bee", undefined)).rejects.toThrow(
      'More than one machine is named "bee": name it by id.',
    );
    expect(await machines.resolve("host_2", undefined)).toMatchObject({
      id: "host_2",
    });
  });
});
