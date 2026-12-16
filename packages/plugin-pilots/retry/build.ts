import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import server from "./server.js";

export async function buildRetry(
  target: string,
  bbVersion: string,
  kind: "preview" | "services" = "services",
) {
  const dir = await mkdtemp(join(import.meta.dirname, "../.retry-"));
  try {
    const pkg = {
      name: "bb-plugin-provider-retry-pilot",
      version: "0.1.0",
      private: true,
      type: "module",
      bb: {
        name: "Provider retry",
        description: "Retry failed turns",
        branding: { icon: "ArrowReloadHorizontal" },
        server: "./server.ts",
      },
    };
    const manifest = () =>
      writeFile(join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    await manifest();
    await writeFile(
      join(dir, "server.ts"),
      kind === "preview"
        ? 'import {providerRetry} from "../../../plugins/provider-retry/server.js";export default providerRetry(undefined,"provider-retry-pilot");'
        : 'export {default} from "../retry/server.js";',
    );
    const toolchain = await resolvePluginBuildToolchain(dir, {
      onFetchStart() {
        throw Error("Expected a workspace toolchain");
      },
    });
    await buildPluginServer(
      dir,
      bbVersion,
      toolchain,
      kind === "preview"
        ? {}
        : {
            serviceManifest: server.services,
            runtimeImports: {
              "@get-bb/plugin-sdk": {
                path: join(
                  import.meta.dirname,
                  "../../plugin-sdk/src/cli-spec.ts",
                ),
              },
            },
          },
    );
    pkg.bb.server = "./dist/server.js";
    await manifest();
    await mkdir(target);
    await copyFile(join(dir, "package.json"), join(target, "package.json"));
    await cp(join(dir, "dist"), join(target, "dist"), { recursive: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
