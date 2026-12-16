import { cp, mkdir, mkdtemp, rm, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginApp,
  buildPluginServer,
  buildPluginHost,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { describeServices } from "@get-bb/plugin";
import { appServices, serverServices, hostServices } from "./api.js";

export async function buildConcurrency(
  target: string,
  bbVersion: string,
  kind: "preview" | "services" = "services",
) {
  const preview = join(
    import.meta.dirname,
    "../../../plugins/concurrency-limit",
  );
  const dir = await mkdtemp(join(import.meta.dirname, "../.concurrency-"));
  try {
    const service = kind === "services";
    const pkg = {
      name: "bb-plugin-concurrency-limit-pilot",
      version: "0.1.0",
      private: true,
      type: "module",
      bb: {
        name: "Concurrency limit",
        description: "Control concurrent threads",
        branding: { icon: "Limitation" },
        server: "./server.ts",
        app: "./app.tsx",
        host: "./host.ts",
      },
    };
    const manifest = () =>
      writeFile(join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    await manifest();
    for (const file of ["server.ts", "host.ts", "app.tsx"]) {
      await copyFile(
        join(service ? import.meta.dirname : preview, file),
        join(dir, file),
      );
    }
    if (service) {
      await copyFile(join(import.meta.dirname, "api.ts"), join(dir, "api.ts"));
    } else {
      for (const file of ["contract", "policy", "settings"]) {
        await writeFile(
          join(dir, file + ".ts"),
          'export * from "../../../plugins/concurrency-limit/' + file + '.js";',
        );
      }
      await writeFile(
        join(dir, "configuration.ts"),
        'import {defineLimits} from "../../../plugins/concurrency-limit/configuration.js";export const limits=defineLimits("concurrency-limit-pilot");',
      );
    }
    const toolchain = await resolvePluginBuildToolchain(dir, {
      onFetchStart() {
        throw Error("Expected a workspace toolchain");
      },
    });
    await buildPluginServer(
      dir,
      bbVersion,
      toolchain,
      service
        ? {
            serviceManifest: describeServices(serverServices),
            hostProvidedZod: false,
            runtimeImports: {
              "@get-bb/plugin-sdk": {
                path: join(import.meta.dirname, "cli.ts"),
              },
            },
          }
        : {},
    );
    await buildPluginHost(
      dir,
      bbVersion,
      toolchain,
      service ? { serviceManifest: describeServices(hostServices) } : {},
    );
    await buildPluginApp(dir, bbVersion, toolchain, {
      ...(service ? { serviceManifest: describeServices(appServices) } : {}),
      minify: true,
      hostProvidedZod: false,
      bundledContentRoots: [
        preview,
        join(import.meta.dirname, "../../shared-ui/src"),
      ],
    });
    pkg.bb.app = "./dist/app.js";
    pkg.bb.server = "./dist/server.js";
    pkg.bb.host = "./dist/host.js";
    await manifest();
    await mkdir(target);
    await copyFile(join(dir, "package.json"), join(target, "package.json"));
    await cp(join(dir, "dist"), join(target, "dist"), { recursive: true });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
