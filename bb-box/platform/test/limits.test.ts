/**
 * The limits of open routes (src/live/limits.ts; docs/protocol/3-live.md, "Open routes"), with
 * small caps and a clock the test moves: per address, and across every address.
 */
import { expect, test } from "vitest";
import { maxOpenAddresses, maxOpenTotal } from "../src/live/front.ts";
import { defaultOpenPerAddress, readSettings } from "../src/settings.ts";
import { addressKey, openLimits } from "../src/live/limits.ts";

const caps = {
  perAddress: 3,
  burst: 5,
  refillPerSecond: 1,
  total: 7,
  addresses: 4,
};

test("an address may hold so many open, and make so many in a burst", () => {
  let clock = 0;
  const limits = openLimits(caps, () => clock);
  const held = [1, 2, 3].map(() => limits.admit("10.0.0.1"));
  expect(held.every((release) => release !== undefined)).toBe(true);
  expect(limits.admit("10.0.0.1")).toBeUndefined();
  held[0]!();
  held[0]!();
  expect(limits.held().open).toBe(2);
  // Two more fit, then the burst is spent until it refills.
  limits.admit("10.0.0.1")!();
  limits.admit("10.0.0.1")!();
  expect(limits.admit("10.0.0.1")).toBeUndefined();
  clock += 1000;
  expect(limits.admit("10.0.0.1")).toBeDefined();
});

test("everyone together may hold so many open, whatever their addresses", () => {
  const limits = openLimits({ ...caps, addresses: 100 }, () => 0);
  const held = Array.from({ length: 7 }, (_, i) => limits.admit(`10.0.1.${i}`));
  expect(held.every((release) => release !== undefined)).toBe(true);
  expect(limits.admit("10.0.2.1")).toBeUndefined();
  held[3]!();
  expect(limits.admit("10.0.2.1")).toBeDefined();
});

test("so many addresses are remembered; a quiet one makes room, a busy one does not", () => {
  let clock = 0;
  const limits = openLimits(caps, () => clock);
  const busy = limits.admit("10.0.3.1");
  for (const address of ["10.0.3.2", "10.0.3.3", "10.0.3.4"])
    limits.admit(address)!();
  expect(limits.admit("10.0.3.5")).toBeUndefined();
  expect(limits.held().addresses).toBe(4);
  // Once the quiet ones have their burst back, they are forgotten for the new one.
  clock += 6000;
  expect(limits.admit("10.0.3.5")).toBeDefined();
  expect(limits.held().addresses).toBe(2);
  busy!();
});

test("an IPv6 address counts as its /64", () => {
  expect(addressKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
  expect(addressKey("2001:0db8:0001:0002:ffff:0:0:9")).toBe(
    "2001:db8:1:2::/64",
  );
  expect(addressKey("::1")).toBe("0:0:0:0::/64");
  expect(addressKey("::ffff:192.0.2.7")).toBe("192.0.2.7");
  expect(addressKey("192.0.2.7")).toBe("192.0.2.7");
  const limits = openLimits(caps, () => 0);
  for (let i = 0; i < 3; i++) limits.admit(`2001:db8:1:2::${i + 1}`);
  expect(limits.admit("2001:db8:1:2:ffff::9")).toBeUndefined();
  expect(limits.admit("2001:db8:1:3::1")).toBeDefined();
});

test("an address counts the same however it is written", () => {
  // An IPv4 address mapped into IPv6, in each way it can be written: the IPv4 address.
  for (const written of [
    "::ffff:192.0.2.7",
    "::FFFF:192.0.2.7",
    "0:0:0:0:0:ffff:192.0.2.7",
    "::ffff:c000:207",
    "0000:0000:0000:0000:0000:ffff:c000:0207",
  ]) {
    expect(addressKey(written), written).toBe("192.0.2.7");
  }
  // A dotted IPv4 tail is two groups, not one.
  expect(addressKey("1::2:3:4:5:6.7.8.9")).toBe("1:0:2:3::/64");
  expect(addressKey("1:0:2:3:4:5:6:7")).toBe("1:0:2:3::/64");
  // A zone is where the address is reached from, not part of it.
  expect(addressKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
});

test("the platform's own caps", () => {
  const { bodyMs, publishIdleMs, openAnswerMs } = readSettings([], {});
  expect([bodyMs, publishIdleMs, openAnswerMs]).toEqual([
    30_000, 30_000, 60_000,
  ]);
  expect([defaultOpenPerAddress, maxOpenTotal, maxOpenAddresses]).toEqual([
    50, 256, 10_000,
  ]);
});

test("the limit per address is a setting: BB_BOX_OPEN_PER_ADDRESS, from 1 to the total", () => {
  const read = (value?: string) =>
    readSettings(
      [],
      value === undefined ? {} : { BB_BOX_OPEN_PER_ADDRESS: value },
    ).openPerAddress;
  expect(read()).toBe(50);
  expect(read("")).toBe(50);
  expect(read("1")).toBe(1);
  expect(read("256")).toBe(256);
  for (const bad of ["0", "257", "2.5", "many", "-3"]) {
    expect(() => read(bad)).toThrow(
      `BB_BOX_OPEN_PER_ADDRESS must be a whole number from 1 to 256, not "${bad}".`,
    );
  }
});
