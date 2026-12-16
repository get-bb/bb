import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginApp,
  buildPluginHost,
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { describeServices } from "@get-bb/plugin";
import { Messages } from "../fixtures/entry-upgrade/api.js";
import { INTEGRATION_APP_VERSION } from "./builtin-plugin-fixture.js";

export const upgradeName = "@bb-upgrade/bb-plugin-archive";
export const releases = ["1.0.0", "1.1.0", "1.2.0", "1.3.0"] as const;
export type Release = (typeof releases)[number];
export const archiveId = "archive";
export function upgradeBundle(version: "0.6.304" | "0.6.324") {
  return readFile(
    join(
      import.meta.dirname,
      "../../../packages/plugin-sdk/scripts/regression/archive",
      version + ".bundle",
    ),
    "base64",
  ).then((bytes) => "data:text/javascript;base64," + bytes);
}

export async function buildUpgrade(
  target: string,
  release: Release,
  machine: string,
  journal: string,
  version: string = release,
) {
  const stable = await upgradeBundle("0.6.304"),
    preview = await upgradeBundle("0.6.324");
  const workerVersion = release === releases[0] ? "0.6.304" : "0.6.324";
  const previewPanel = release === releases[3];
  const services = release === releases[2] || previewPanel;
  const dir = await mkdtemp(join(import.meta.dirname, "../.upgrade-build-"));
  try {
    await cp(join(import.meta.dirname, "../fixtures/entry-upgrade"), dir, {
      recursive: true,
    });
    const pkg = {
      name: upgradeName,
      version,
      private: true,
      type: "module",
      bb: {
        name: "Archive",
        description: "Compatibility test",
        branding: { icon: "Archive" },
        server: services ? "./owner.mjs" : "./server.mjs",
        app: "./app.tsx",
        host: "./host.mjs",
      },
    };
    const manifest = join(dir, "package.json");
    await writeFile(manifest, JSON.stringify(pkg));
    const inputs = {
      stable,
      journal,
      machine,
      release: version,
      workerVersion,
      workerBundle: workerVersion === "0.6.304" ? stable : preview,
      previewPanel,
      appBundle: previewPanel ? preview : stable,
    };
    await writeFile(
      join(dir, "inputs.js"),
      Object.entries(inputs)
        .map(
          ([key, value]) =>
            "export const " + key + "=" + JSON.stringify(value) + ";",
        )
        .join("\n"),
    );
    const toolchain = await resolvePluginBuildToolchain(dir, {
      onFetchStart() {
        throw Error("Expected offline plugin build tools");
      },
    });
    await buildPluginServer(
      dir,
      INTEGRATION_APP_VERSION,
      toolchain,
      services
        ? {
            v1Owner: true,
            serviceManifest: describeServices({ provides: [Messages] }),
          }
        : {},
    );
    await buildPluginApp(dir, INTEGRATION_APP_VERSION, toolchain);
    await buildPluginHost(dir, INTEGRATION_APP_VERSION, toolchain);
    for (const [file, bytes] of [
      ["server", stable],
      ["host", inputs.workerBundle],
      ["app", inputs.appBundle],
    ] as const) {
      const code = await readFile(join(dir, "dist", file + ".js"), "utf8");
      if (!code.includes(bytes))
        throw Error("Missing original " + file + " fixture");
    }
    if (services) pkg.bb.server = "./dist/server.js";
    await writeFile(manifest, JSON.stringify(pkg));
    await cp(dir, target, { recursive: true });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
