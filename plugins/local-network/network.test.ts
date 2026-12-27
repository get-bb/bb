import type { ServerAccessListening } from "@get-bb/plugin/experimental";
import { describe, expect, it } from "vitest";
import { createLocalNetwork, detectAddresses } from "./network.js";

const entry = (address: string, internal = false) => [
  {
    address,
    netmask: "255.255.255.0",
    family: "IPv4" as const,
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`,
  },
];
const interfaces = () => ({
  lo0: entry("127.0.0.1", true),
  en0: entry("192.168.1.5"),
  bridge100: entry("192.168.139.3"),
  utun4: entry("100.101.102.103"),
  awdl0: entry("169.254.10.20"),
  eth1: entry("203.0.113.9"),
  empty: undefined,
});

function network(
  primary: string | null,
  answer: Partial<ServerAccessListening> = {},
) {
  const asked: (readonly string[])[] = [];
  return {
    asked,
    ...createLocalNetwork({
      readInterfaces: interfaces,
      findPrimaryAddress: async () => primary,
      listenOn(addresses) {
        asked.push(addresses);
        return {
          permission: "allowed",
          port: 38886,
          addresses: [...addresses],
          error: null,
          ...answer,
        };
      },
    }),
  };
}

describe("local network", () => {
  it("finds only private IPv4 addresses", () => {
    expect(detectAddresses(interfaces)).toEqual([
      "192.168.1.5",
      "192.168.139.3",
    ]);
  });

  it("asks for every address until it knows which one this computer uses", async () => {
    const lan = network("192.168.1.5");
    expect(lan.availability()).toEqual({
      status: "available",
      serverUrl: "http://192.168.1.5:38886",
      otherUrls: ["http://192.168.139.3:38886"],
    });
    await lan.rescan();
    expect(lan.availability()).toEqual({
      status: "available",
      serverUrl: "http://192.168.1.5:38886",
      otherUrls: [],
    });
    expect(lan.asked.at(-1)).toEqual(["192.168.1.5"]);
  });

  it("keeps every address when the one in use is not on a private network", async () => {
    const lan = network("203.0.113.9");
    await lan.rescan();
    expect(lan.asked.at(-1)).toEqual(["192.168.1.5", "192.168.139.3"]);
  });

  it.each([
    [{ permission: "off" }, "setup-required", /^Add it/],
    [{ permission: "sign-in-required" }, "setup-required", /Require sign-in/],
    [{ addresses: [] }, "unavailable", /no private local network address/],
    [{ addresses: [], error: "address in use" }, "unavailable", /in use/],
  ] satisfies [Partial<ServerAccessListening>, string, RegExp][])(
    "says why it is not available: %o",
    (answer, status, message) => {
      expect(network(null, answer).availability()).toEqual({
        status,
        message: expect.stringMatching(message),
      });
    },
  );
});
