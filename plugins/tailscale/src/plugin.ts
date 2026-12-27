import {
  Background,
  Cli,
  Server,
  Storage,
  type StorageApi,
} from "@get-bb/plugin";
import { ServerAccess } from "@get-bb/plugin/experimental";
import {
  definePlugin,
  type ServerContext,
  type ServerPlugin,
} from "@get-bb/plugin/server";
import { z } from "zod";
import { registerTailscaleCli } from "./cli.js";
import { TailscaleService } from "./rpc.js";
import { systemTailscale, type LocateTailscale } from "./tailscale-cli.js";
import {
  Tailscale,
  type OwnershipStore,
  type TailscaleTiming,
} from "./tailscale.js";

export const TAILSCALE_PROVIDER_ID = "tailscale";
export const OWNED_MAPPING_KEY = "owned-serve-mapping";
const POLL_INTERVAL_MS = 30_000;

const inject = [Background, Cli, Server, ServerAccess, Storage] as const;
const provides = [TailscaleService] as const;

const ownedMappingSchema = z
  .object({
    port: z.number().int().min(1).max(65535),
    target: z.string().url(),
  })
  .strict();

export interface TailscalePluginOptions {
  locate?: LocateTailscale;
  fetch?: typeof fetch;
  now?: () => number;
  timing?: Partial<TailscaleTiming>;
  pollIntervalMs?: number;
  listening?: (address: string, port: number) => Promise<boolean>;
}

function kvOwnership(kv: StorageApi["kv"]): OwnershipStore {
  return {
    async get() {
      const raw = await kv.get<unknown>(OWNED_MAPPING_KEY);
      if (raw === undefined) return null;
      const parsed = ownedMappingSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },
    set: (mapping) => kv.set(OWNED_MAPPING_KEY, mapping),
    clear: () => kv.delete(OWNED_MAPPING_KEY),
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export function createTailscalePlugin(
  options: TailscalePluginOptions = {},
): ServerPlugin {
  function apply(ctx: ServerContext<typeof inject, typeof provides>): void {
    const tailscale = new Tailscale({
      locate: options.locate ?? systemTailscale(),
      target: () => ctx.server.loopbackBaseUrl,
      ownership: kvOwnership(ctx.storage.kv),
      fetch: options.fetch ?? fetch,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.timing === undefined ? {} : { timing: options.timing }),
      ...(options.listening === undefined
        ? {}
        : { listening: options.listening }),
      onChange: (status, availabilityChanged) => {
        void service.emit("changed", status).catch((error: unknown) => {
          if (ctx.signal.aborted) return;
          ctx.log.warn(
            `Couldn't publish Tailscale status: ${errorText(error)}`,
          );
        });
        if (availabilityChanged) ctx.serverAccess.recheck();
      },
    });

    ctx.serverAccess.register({
      id: TAILSCALE_PROVIDER_ID,
      displayName: "Tailscale",
      routeKind: "private-overlay",
      description:
        "Use this server's private tailnet address (Tailscale Serve). Machines must be on the same tailnet.",
      availability: () => tailscale.availability(),
      async acquire({ hostId, signal }) {
        signal.throwIfAborted();
        const availability = await tailscale.availability();
        if (availability.status !== "available") {
          return { status: "failed", message: availability.message };
        }
        return { id: hostId, serverUrl: availability.serverUrl };
      },
      async release() {},
    });

    const controls = {
      status: () => tailscale.status({ maxAgeMs: 0 }),
      setup: () => tailscale.setup(),
      teardown: () => tailscale.teardown(),
    };
    const service = ctx.provide(TailscaleService, controls);
    registerTailscaleCli(ctx, controls);

    ctx.background.service("monitor", async ({ signal }) => {
      while (!signal.aborted) {
        await tailscale.refresh().catch((error: unknown) => {
          ctx.log.warn(`Couldn't read Tailscale status: ${errorText(error)}`);
        });
        await sleep(options.pollIntervalMs ?? POLL_INTERVAL_MS, signal);
      }
    });
  }
  return definePlugin({ inject, provides, apply });
}
