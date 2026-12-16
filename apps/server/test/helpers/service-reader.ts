import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import {
  describeServices,
  type Service,
  type ServiceClient,
} from "@get-bb/plugin";
import { vi, expect } from "vitest";
import type { Definition } from "@get-bb/plugin/server";
import type { TestAppHarness } from "./test-app.js";

export async function installServiceReader<S extends Service>(
  server: Pick<TestAppHarness, "pluginService" | "config">,
  pluginId: string,
  contract: S,
  probe: (client: ServiceClient<S>) => Promise<unknown>,
  mode: "probe" | "register" = "probe",
) {
  const state: {
    probe: typeof probe;
    mode: typeof mode;
    client?: ServiceClient<S>;
    scoped?: (signal: AbortSignal) => ServiceClient<S>;
    refused?: string;
  } = { probe, mode };
  const key = "__bbReader_" + pluginId;
  vi.stubGlobal(key, state);
  const serviceManifest = describeServices({ inject: [contract] });
  await installReader(
    server,
    pluginId,
    serviceManifest,
    `
   export const services=${JSON.stringify(serviceManifest)};
   export async function apply(ctx){
    const state=globalThis[${JSON.stringify(key)}];
    const client=ctx.get(${JSON.stringify(contract.id)});
    try{await state.probe(client)}catch(error){if(state.mode==="register")throw error;state.refused=error.message}
    ctx.effect(()=>{
      state.client=client;
      state.scoped=signal=>ctx.get(${JSON.stringify(contract.id)},signal);
    });
   }
 `,
  );
  if (!state.client || !state.scoped) throw Error("Missing installed reader");
  return { client: state.client, refused: state.refused, scoped: state.scoped };
}

type Harness = Pick<TestAppHarness, "pluginService" | "config">;
export function installServiceEntry(
  server: Harness,
  pluginId: string,
  entry: Definition,
  hostBridge = false,
) {
  const key = "__bbListener_" + pluginId;
  vi.stubGlobal(key, entry);
  return installReader(
    server,
    pluginId,
    entry.services,
    `
   export const {services,apply}=globalThis[${JSON.stringify(key)}];
 `,
    hostBridge,
  );
}

async function installReader(
  server: Harness,
  pluginId: string,
  serviceManifest: Definition["services"],
  code: string,
  hostBridge = false,
) {
  const root = join(server.config.dataDir, pluginId);
  await mkdir(root);
  const pkg = {
    name: "bb-plugin-" + pluginId,
    version: "1.0.0",
    type: "module",
    bb: {
      name: pluginId,
      description: "Installed reader",
      branding: { icon: "Zap" },
      server: "./dist/server.js",
      ...(hostBridge ? { host: "./bridge.ts" } : {}),
    },
  };
  await writeFile(join(root, "package.json"), JSON.stringify(pkg));
  if (hostBridge)
    await writeFile(
      join(root, "bridge.ts"),
      "export const experimental_providerBridge={experimental_apiVersion:1,handleLine(){}};",
    );
  const serverEntry = join(root, "reader.mjs");
  await writeFile(serverEntry, code);
  const toolchain = await resolvePluginBuildToolchain(root, {
    onFetchStart() {
      throw Error("Expected workspace toolchain");
    },
  });
  await buildPluginServer(root, "0.9.0", toolchain, {
    validatedConfig: {
      serverEntry,
      packageName: pkg.name,
      pluginVersion: pkg.version,
    },
    serviceManifest,
  });
  const row = await server.pluginService.installPath(root);
  expect(row.status, row.statusDetail ?? pluginId).toBe("running");
}
