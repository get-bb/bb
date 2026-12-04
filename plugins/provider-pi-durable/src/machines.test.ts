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
    expect(await machines.resolve("host_2")).toMatchObject({ id: "host_2" });
    expect(await machines.resolve(" BEE ")).toMatchObject({ id: "host_1" });
    expect(await machines.resolve("omarchy")).toMatchObject({ id: "host_2" });
  });

  it("says which machines there are when the name matches none", async () => {
    const machines = createMachines(async () => [
      record("host_1", "bee"),
      record("host_2", "asus", "disconnected"),
    ]);
    await expect(machines.resolve("mac")).rejects.toThrow(
      'There is no machine "mac". The machines are: bee (id host_1, online), asus (id host_2, offline).',
    );
  });

  it("says so when no machine is enrolled", async () => {
    const machines = createMachines(async () => []);
    expect(await machines.list()).toEqual([]);
    await expect(machines.resolve("bee")).rejects.toThrow(
      `There is no machine "bee". ${NO_MACHINES_TEXT}`,
    );
  });

  it("refuses an offline machine and a name two machines share", async () => {
    const machines = createMachines(async () => [
      record("host_1", "bee"),
      record("host_2", "bee"),
      record("host_3", "asus", "disconnected"),
    ]);
    await expect(machines.resolve("asus")).rejects.toThrow(
      'The machine "asus" is offline, so nothing can run on it now.',
    );
    await expect(machines.resolve("bee")).rejects.toThrow(
      'More than one machine is named "bee": name it by id.',
    );
    expect(await machines.resolve("host_2")).toMatchObject({ id: "host_2" });
  });
});
