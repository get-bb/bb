import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  readServiceDeclarations,
  stageServicePackage,
} from "../plugin-service-build.js";

const pkg = {
  name: "bb-plugin-sample",
  version: "1.0.0",
  bb: {
    name: "Sample",
    description: "Test service",
    branding: { icon: "Zap" },
    server: "./server.ts",
  },
};

const empty = { format: 1, inject: [], optional: [], provides: [] };
const offer = {
  id: "sample",
  runtime: "server",
  version: "1.0.0",
  members: {
    current: { kind: "state", schema: { output: { type: "string" } } },
  },
};

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "bb-service-build-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
  await writeFile(
    join(dir, "server.ts"),
    'throw Error("Do not import this file");',
  );
  return dir;
}

it("requires an exact data-only declaration for each entry and does not accept provider bridge grants", async () => {
  const root = await fixture();
  const path = join(root, "services.json");
  const server = { ...empty, provides: [offer] };
  const app = { ...empty, inject: [{ contract: offer, range: "^1" }] };
  const host = { ...empty, provides: [{ ...offer, runtime: "host" }] };
  const all = { ...pkg, bb: { ...pkg.bb, app: "./app.ts", host: "./host.ts" } };
  const write = (value: unknown) => writeFile(path, JSON.stringify(value));
  await expect(readServiceDeclarations(root, pkg)).rejects.toThrow(
    "npm run declarations",
  );
  await write({ server });
  expect(await readServiceDeclarations(root, pkg)).toEqual({ server });
  await expect(readServiceDeclarations(root, all)).rejects.toThrow("bb.app");
  await write({ server, app });
  await expect(readServiceDeclarations(root, pkg)).rejects.toThrow("bb.app");
  await expect(readServiceDeclarations(root, all)).rejects.toThrow("bb.host");
  await write({ server, app, host });
  expect(await readServiceDeclarations(root, all)).toEqual({
    server,
    app,
    host,
  });
  for (const value of [
    { server, app, host, v1Owner: true },
    { server: { ...server, v1Owner: true }, app, host },
    { server: host, app, host },
    { server, app: server, host },
    { server, app, host: empty },
  ]) {
    await write(value);
    await expect(readServiceDeclarations(root, all)).rejects.toThrow();
  }
});

it("never replaces an unrelated directory when staging a build", async () => {
  const root = await fixture();
  const output = join(root, ".bb-preview");
  await mkdir(join(output, "package"), { recursive: true });
  const file = join(output, "package/keep");
  await writeFile(file, "original");
  await expect(stageServicePackage(root, pkg.name)).rejects.toThrow(
    "unrelated",
  );
  await writeFile(join(output, ".generated"), "other");
  await expect(stageServicePackage(root, pkg.name)).rejects.toThrow(
    "unrelated",
  );
  expect(await readFile(file, "utf8")).toBe("original");
});
