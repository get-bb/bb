import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { join } from "node:path";
import { mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { INTEGRATION_APP_VERSION } from "./builtin-plugin-fixture.js";
import { execHostFile, hostToolchain } from "@bb/process-utils";
import {
  upgradeBundle,
  buildUpgrade,
  releases,
  upgradeName as name,
} from "./entry-upgrade.js";

async function buildPreview(dir: string, version: string) {
  await mkdir(dir);
  const archive = await upgradeBundle("0.6.324");
  const pkg = {
    name,
    version,
    type: "module",
    private: true,
    bb: {
      server: "./preview.mjs",
      branding: { icon: "Archive" },
      name: "Archive",
      description: "Archived preview server",
    },
  };
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
  await writeFile(
    join(dir, "preview.mjs"),
    "const source=" +
      JSON.stringify(archive) +
      ";export default (await import(source)).server;",
  );
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected offline tools");
    },
  });
  const { jsPath } = await buildPluginServer(
    dir,
    INTEGRATION_APP_VERSION,
    toolchain,
  );
  if (!(await readFile(jsPath, "utf8")).includes(archive))
    throw Error("Missing original server fixture");
}

export async function withUpgradeRegistry(
  root: string,
  hostId: string,
  journal: string,
  run: () => Promise<void>,
) {
  const cache = join(root, "npm-cache");
  const packs = join(root, "tarballs");
  await mkdir(packs);
  const tarballs = new Map<string, Buffer>();
  for (const version of ["0.9.0", releases[0], releases[3], "1.4.0"] as const) {
    const dir = join(root, "package-" + version);
    const corrupt = version === "1.4.0";
    if (version === "0.9.0") await buildPreview(dir, version);
    else
      await buildUpgrade(
        dir,
        corrupt ? releases[3] : version,
        hostId,
        journal,
        version,
      );
    if (corrupt) await appendFile(join(dir, "dist/host.js"), "\n");
    const { stdout } = await execHostFile(
      process.execPath,
      [
        hostToolchain.bundledNpmCli(),
        "pack",
        "--offline",
        "--ignore-scripts",
        "--pack-destination",
        packs,
        "--cache",
        cache,
        "--no-update-notifier",
        "--silent",
      ],
      { cwd: dir },
    );
    const bytes = await readFile(join(packs, stdout.trim()));
    tarballs.set(version, bytes);
  }
  let registry = "";
  const server = createServer((req, res) => {
    const path = (req.url ?? "")
      .replace(/^\/%40/u, "/@")
      .replace(/%2f/giu, "/");
    const bytes = tarballs.get(path.slice(1).replace(/\.tgz$/u, ""));
    if (bytes) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(bytes);
    } else if (path === "/" + name) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          name,
          "dist-tags": { latest: releases[3] },
          versions: Object.fromEntries(
            [...tarballs].map(([version, tarball]) => [
              version,
              {
                name,
                version,
                dist: {
                  tarball: registry + version + ".tgz",
                  shasum: createHash("sha1").update(tarball).digest("hex"),
                  integrity:
                    "sha512-" +
                    createHash("sha512").update(tarball).digest("base64"),
                },
              },
            ]),
          ),
        }),
      );
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const config = join(root, "npmrc");
  const overrides = {
    NPM_CONFIG_USERCONFIG: config,
    npm_config_cache: cache,
    npm_config_update_notifier: "false",
    npm_config_fetch_retries: "0",
  };
  const previous = new Map<string, string | undefined>();
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw Error("Expected local registry address");
    registry = "http://127.0.0.1:" + address.port + "/";
    await writeFile(
      config,
      "@bb-upgrade:registry=" + registry + "\nregistry=" + registry + "\n",
    );
    for (const [key, value] of Object.entries(overrides)) {
      previous.set(key, process.env[key]);
      process.env[key] = value;
    }
    await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
