import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginHost,
  buildPluginApp,
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { describeServices } from "@get-bb/plugin";
import { hostServices, serverServices, appServices } from "./api.js";

export async function buildKeepAwake(
  target: string,
  bbVersion: string,
  options: {
    server?: "preview" | "services";
    host?: "preview" | "services";
    powerModule?: string;
  } = {},
) {
  const preview = join(import.meta.dirname, "../../../plugins/keep-awake");
  const services = import.meta.dirname;
  const dir = await mkdtemp(join(services, "../.keep-awake-"));
  try {
    const pkg = {
      name: "bb-plugin-keep-awake-pilot",
      type: "module",
      private: true,
      version: "0.1.0",
      bb: {
        name: "Keep Awake",
        description: "Keep selected machines awake while bb runs.",
        branding: { icon: "Coffee" },
        server: "./server.ts",
        host: "./host.ts",
        app: "./app.tsx",
      },
    };
    const server = options.server === "preview" ? preview : services;
    const host = options.host === "preview" ? preview : services;
    await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
    const stage = (root: string, file: string) =>
      copyFile(join(root, file), join(dir, file));
    await stage(server, "server.ts");
    await stage(server, "app.tsx");
    await stage(host, "host.ts");
    await copyFile(
      options.powerModule ?? join(host, "power.ts"),
      join(dir, "power.ts"),
    );
    if (server === services || host === services)
      await stage(services, "api.ts");
    if (host === services) await stage(services, "worker.ts");
    else await stage(preview, "controller.ts");
    if (server === preview) {
      await stage(services, "configuration.ts");
      await stage(preview, "model.ts");
      await writeFile(
        join(dir, "settings.tsx"),
        'export {KeepAwakeSettings} from "../../../plugins/keep-awake/settings.tsx";',
      );
      await stage(preview, "preferences.ts");
      await stage(preview, "cli.ts");
      await stage(preview, "reconcile.ts");
    }
    if (server === preview || host === preview)
      await stage(preview, "contract.ts");
    const toolchain = await resolvePluginBuildToolchain(dir, {
      onFetchStart() {
        throw Error("Expected local plugin build tools");
      },
    });
    await buildPluginServer(
      dir,
      bbVersion,
      toolchain,
      server === services
        ? {
            serviceManifest: describeServices(serverServices),
            runtimeImports: {
              "@get-bb/plugin-sdk": {
                path: join(services, "../../plugin-sdk/src/cli-spec.ts"),
              },
            },
          }
        : {},
    );
    await buildPluginHost(
      dir,
      bbVersion,
      toolchain,
      host === services
        ? { serviceManifest: describeServices(hostServices) }
        : {},
    );
    await buildPluginApp(dir, bbVersion, toolchain, {
      ...(server === services
        ? { serviceManifest: describeServices(appServices) }
        : {}),
      minify: true,
      hostProvidedZod: false,
      bundledContentRoots: [preview, join(services, "../../shared-ui/src")],
    });
    await mkdir(target);
    pkg.bb.app = "./dist/app.js";
    await cp(join(dir, "dist"), join(target, "dist"), { recursive: true });
    pkg.bb.server = "./dist/server.js";
    pkg.bb.host = "./dist/host.js";
    await writeFile(
      join(target, "package.json"),
      JSON.stringify(pkg, null, 2) + "\n",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
