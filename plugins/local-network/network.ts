import { createSocket } from "node:dgram";
import { BlockList } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type {
  ServerAccessListening,
  ServerAccessProviderDeclaration,
} from "@get-bb/plugin/experimental";

const PROBE_ADDRESS = "1.1.1.1";
const PRIVATE_NETWORKS = new BlockList();
PRIVATE_NETWORKS.addSubnet("10.0.0.0", 8);
PRIVATE_NETWORKS.addSubnet("172.16.0.0", 12);
PRIVATE_NETWORKS.addSubnet("192.168.0.0", 16);

type ReadInterfaces = () => NodeJS.Dict<NetworkInterfaceInfo[]>;

export interface LocalNetworkEnv {
  listenOn(addresses: readonly string[]): ServerAccessListening;
  readonly readInterfaces?: ReadInterfaces;
  readonly findPrimaryAddress?: () => Promise<string | null>;
}

export function detectAddresses(
  readInterfaces: ReadInterfaces = networkInterfaces,
): string[] {
  const addresses = Object.values(readInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter(
      (entry) =>
        entry.family === "IPv4" &&
        !entry.internal &&
        PRIVATE_NETWORKS.check(entry.address),
    )
    .map((entry) => entry.address);
  return [...new Set(addresses)].sort();
}

export function findPrimaryAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const finish = (address: string | null) => {
      socket.close();
      resolve(address);
    };
    socket.once("error", () => finish(null));
    socket.connect(53, PROBE_ADDRESS, () => {
      try {
        finish(socket.address().address);
      } catch {
        finish(null);
      }
    });
  });
}

export function createLocalNetwork(env: LocalNetworkEnv) {
  const findPrimary = env.findPrimaryAddress ?? findPrimaryAddress;
  let primary: string | null = null;

  function listen(): ServerAccessListening {
    const detected = detectAddresses(env.readInterfaces);
    return env.listenOn(
      primary !== null && detected.includes(primary) ? [primary] : detected,
    );
  }

  const network = {
    listen,
    async rescan(): Promise<void> {
      primary = await findPrimary();
      listen();
    },
    availability() {
      const { permission, addresses, error, port } = listen();
      if (permission === "off")
        return {
          status: "setup-required" as const,
          message: "Add it to let devices on this network reach bb",
        };
      if (permission === "sign-in-required")
        return {
          status: "setup-required" as const,
          message:
            "Turn on Require sign-in in Settings → Devices (or run `bb access require-sign-in on`) so bb opens to this network only for signed-in devices",
        };
      const [serverUrl, ...otherUrls] = addresses.map(
        (address) => `http://${address}:${port}`,
      );
      if (serverUrl === undefined)
        return {
          status: "unavailable" as const,
          message:
            error ?? "This computer has no private local network address",
        };
      return { status: "available" as const, serverUrl, otherUrls };
    },
  };
  const provider: ServerAccessProviderDeclaration = {
    id: "local-network",
    displayName: "Local network",
    description:
      "Devices on this network reach bb directly. Anyone on the network can use bb, so only turn this on for a network you trust.",
    routeKind: "local-network",
    availability: network.availability,
    async acquire({ hostId, signal }) {
      signal.throwIfAborted();
      const found = network.availability();
      return found.status === "available"
        ? { id: hostId, serverUrl: found.serverUrl }
        : { status: "failed", message: found.message };
    },
    async release() {},
  };
  return { ...network, provider };
}
