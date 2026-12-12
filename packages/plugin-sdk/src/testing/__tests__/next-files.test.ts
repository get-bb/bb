import { it, expect } from "vitest";
import { definePlugin, files, testFactory, type Files } from "../../next.js";
import { createFakePluginHost } from "../index.js";
async function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: "reader" });
  let area: Files | undefined;
  await testFactory(
    definePlugin({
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
