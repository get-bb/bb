import { createServer, type Server } from "node:http";
import { BlockList, isIPv4, type Socket } from "node:net";
import { isLoopbackHostname } from "@bb/config/loopback";
import type { ServerBindHost } from "@bb/config/server";
import type { ServerAccessListening } from "@get-bb/plugin-sdk";
import type { ServerLogger } from "../../types.js";

const PRIVATE_NETWORKS = new BlockList();
PRIVATE_NETWORKS.addSubnet("10.0.0.0", 8);
PRIVATE_NETWORKS.addSubnet("172.16.0.0", 12);
PRIVATE_NETWORKS.addSubnet("192.168.0.0", 16);

export interface LocalNetworkState extends ServerAccessListening {
  bindHost: ServerBindHost;
}

export interface LocalNetworkListenersOptions {
  bindHost: ServerBindHost;
  port: number;
  logger: Pick<ServerLogger, "info" | "warn">;
  permission(): ServerAccessListening["permission"];
}

interface Listener {
  server: Server;
  sockets: Set<Socket>;
}

function closeListener(listener: Listener): void {
  listener.server.close();
  for (const socket of listener.sockets) socket.destroy();
  listener.sockets.clear();
}

export class LocalNetworkListeners {
  private readonly requests = new Map<object, readonly string[]>();
  private readonly listeners = new Map<string, Listener>();
  private readonly failures = new Map<string, string>();
  private target: Server | null = null;

  constructor(private readonly options: LocalNetworkListenersOptions) {}

  listenOn(owner: object, addresses: readonly string[]): LocalNetworkState {
    for (const address of addresses) {
      if (!isIPv4(address) || !PRIVATE_NETWORKS.check(address)) {
        throw new Error(
          `bb listens only on private IPv4 addresses, not on ${address}`,
        );
      }
    }
    this.requests.set(owner, [...addresses]);
    this.reconcile();
    return this.state();
  }

  release(owner: object): void {
    if (this.requests.delete(owner)) this.reconcile();
  }

  state(): LocalNetworkState {
    const { bindHost, port } = this.options;
    const permission = this.options.permission();
    const listening =
      permission === "allowed" &&
      (this.target !== null || !isLoopbackHostname(bindHost));
    const errors = [...this.failures.values()];
    return {
      bindHost,
      port,
      permission,
      addresses: listening
        ? this.requested().filter((address) => !this.failures.has(address))
        : [],
      error:
        permission === "allowed" && errors.length > 0
          ? errors.join("; ")
          : null,
    };
  }

  attach(target: Server): void {
    this.target = target;
    this.reconcile();
  }

  reconcile(): void {
    const target = this.target;
    if (target === null) return;
    const wanted = new Set(
      this.options.permission() === "allowed" &&
        isLoopbackHostname(this.options.bindHost)
        ? this.requested()
        : [],
    );
    for (const [address, listener] of this.listeners) {
      if (wanted.has(address)) continue;
      this.listeners.delete(address);
      closeListener(listener);
      this.options.logger.info({ address }, "Stopped local network listener");
    }
    for (const address of this.failures.keys()) {
      if (!wanted.has(address)) this.failures.delete(address);
    }
    for (const address of wanted) {
      if (this.listeners.has(address)) continue;
      this.listen(target, address);
    }
  }

  stop(): void {
    this.target = null;
    for (const listener of this.listeners.values()) closeListener(listener);
    this.listeners.clear();
    this.failures.clear();
    this.requests.clear();
  }

  private requested(): string[] {
    return [...new Set([...this.requests.values()].flat())];
  }

  private listen(target: Server, address: string): void {
    const server = createServer();
    const listener: Listener = { server, sockets: new Set() };
    server.on("connection", (socket) => {
      listener.sockets.add(socket);
      socket.once("close", () => listener.sockets.delete(socket));
    });
    server.on("request", (request, response) => {
      target.emit("request", request, response);
    });
    server.on("upgrade", (request, socket, head) => {
      target.emit("upgrade", request, socket, head);
    });
    this.listeners.set(address, listener);
    server.once("error", (error) => {
      if (this.listeners.get(address) === listener) {
        this.listeners.delete(address);
      }
      this.failures.set(address, `${address}: ${error.message}`);
      this.options.logger.warn(
        { address, error: error.message },
        "Could not listen on the local network address",
      );
    });
    server.listen(this.options.port, address, () => {
      this.failures.delete(address);
      this.options.logger.info(
        { address, port: this.options.port },
        "Listening on the local network address",
      );
    });
  }
}

const CLOSED: LocalNetworkState = {
  bindHost: "127.0.0.1",
  port: 0,
  permission: "off",
  addresses: [],
  error: null,
};

let current: LocalNetworkListeners | null = null;

export function setLocalNetworkListeners(
  value: LocalNetworkListeners | null,
): void {
  current = value;
}

export function localNetworkState(): LocalNetworkState {
  return current?.state() ?? CLOSED;
}

export function listenOnLocalNetwork(
  owner: object,
  addresses: readonly string[],
): ServerAccessListening {
  const { bindHost: _, ...listening } =
    current?.listenOn(owner, addresses) ?? CLOSED;
  return listening;
}

export function releaseLocalNetwork(owner: object): void {
  current?.release(owner);
}
