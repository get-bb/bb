import { describe, expect, it } from "vitest";
import { resolveMachineHostId } from "./machine-host-ids";

const HOSTS = [
  { id: "host_zrbu2ux2cw", name: "M4" },
  { id: "host_stzudmkj6u", name: "M5" },
  { id: "host_nwqfteeqz4", name: "Intel" },
  { id: "host_twinoneaaa", name: "twin" },
  { id: "host_twintwobbb", name: "Twin" },
  { id: "host_spacedccc", name: "Build box" },
];

describe("resolveMachineHostId", () => {
  it.each([
    ["M4", "host_zrbu2ux2cw"],
    ["m4", "host_zrbu2ux2cw"],
    ["INTEL", "host_nwqfteeqz4"],
    ["host_stzudmkj6u", "host_stzudmkj6u"],
    ["HOST_STZUDMKJ6U", "host_stzudmkj6u"],
  ])("resolves %s", (machine, hostId) => {
    expect(resolveMachineHostId(HOSTS, machine)).toBe(hostId);
  });

  it.each([
    ["M9", "no machine has that name"],
    ["M", "names match whole, not by prefix"],
    ["twin", "two machines share the name"],
    ["Build", "names with spaces cannot be written"],
  ])("does not resolve %s (%s)", (machine) => {
    expect(resolveMachineHostId(HOSTS, machine)).toBeNull();
  });

  it("finds a machine with a spaced name by its host id", () => {
    expect(resolveMachineHostId(HOSTS, "host_spacedccc")).toBe(
      "host_spacedccc",
    );
  });
});
