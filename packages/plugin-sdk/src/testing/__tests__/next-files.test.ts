import { it, expect } from "vitest";
import { defineComponent, files, testFactory, type Files } from "../../next.js";
import { createFakePluginHost } from "../index.js";
async function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: "reader" });
  let area: Files | undefined;
  await testFactory(
    defineComponent({
      inject: { fs: files },
      apply(ctx) {
        area = ctx.fs;
        expect(ctx).not.toHaveProperty("files");
        expect(ctx).not.toHaveProperty("legacy");
      },
    }),
  )(bb);
  if (!area) throw new Error("Missing files");
  return { area, harness, sdk: harness.sdk };
}
it("pins the host, preserves read options and scopes cancellation without fetching a resource", async () => {
  const { area, harness, sdk } = await setup();
  expect(() => area.onHost(" ")).toThrow();
  const fs = area.onHost("machine");
  expect(sdk.calls).toHaveLength(0);
  for (const method of ["read", "list", "listPaths"])
    sdk.stub("files." + method, async () => null);
  const caller = new AbortController();
  const request = {
    path: "/repo/file",
    rootPath: "/repo",
    ref: "HEAD",
    hostId: "other",
    signal: caller.signal,
  };
  await fs.read(request);
  await fs.list({ path: "/repo", query: "test", excludeNames: ["dist"] });
  await fs.listPaths({
    path: "/repo",
    includeFiles: true,
    includeDirectories: false,
  });
  await area.defaultHost().read(request);
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { hostId: "machine", ref: "HEAD", rootPath: "/repo" },
    { hostId: "machine", query: "test", excludeNames: ["dist"] },
    { hostId: "machine", includeFiles: true, includeDirectories: false },
    { hostId: undefined },
  ]);
  caller.abort();
  expect(sdk.calls[0]?.args[0]).toMatchObject({ signal: { aborted: true } });
  await expect(fs.read(request)).rejects.toMatchObject({ name: "AbortError" });
  await harness.dispose();
  await expect(fs.list({ path: "/" })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(sdk.calls).toHaveLength(4);
});

it("keeps host pinning and conflict semantics across edits and cancels previews on disposal", async () => {
  const { area, harness, sdk } = await setup();
  const fs = area.onHost("one");
  const conflict = { outcome: "conflict", currentSha256: "changed" };
  sdk.stub("files.write", async () => conflict);
  for (const method of ["mkdir", "move", "remove", "createPreview"])
    sdk.stub("files." + method, async () => null);
  const file = { hostId: "other", rootPath: "/r", path: "/r/a" };
  const options = {
    ...file,
    content: "YQ==",
    contentEncoding: "base64" as const,
    expectedSha256: null,
    createParents: true,
    mode: 384,
  };
  expect(await fs.write(options)).toEqual(conflict);
  await fs.mkdir({ ...file, recursive: true });
  await fs.move({
    rootPath: "/r",
    sourcePath: "/r/a",
    destinationPath: "/r/b",
  });
  await fs.remove({ ...file, recursive: false });
  await fs.createPreview({ rootPath: "/r", ttlMs: 5000 });
  expect(sdk.calls.map((c) => c.args[0])).toMatchObject([
    { ...options, hostId: "one" },
    { hostId: "one", recursive: true },
    { hostId: "one", destinationPath: "/r/b" },
    { hostId: "one", recursive: false },
    { hostId: "one", rootPath: "/r", ttlMs: 5000 },
  ]);
  await harness.dispose();
  expect(sdk.calls.at(-1)?.args[0]).toMatchObject({
    signal: { aborted: true },
  });
  await expect(fs.write(options)).rejects.toMatchObject({ name: "AbortError" });
  await expect(fs.remove(file)).rejects.toMatchObject({ name: "AbortError" });
  expect(sdk.calls).toHaveLength(5);
});
