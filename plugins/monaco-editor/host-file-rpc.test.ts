import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import plugin from "./server";

it("reads an absolute host file with an explicit host and no environment", async () => {
  const hostId = "editor-test-host";
  const rootPath = "/fixture/project";
  const path = `${rootPath}/example.ts`;
  const content = "export const example = true;";
  const source = {
    kind: "host",
    environmentId: null,
    projectId: null,
    threadId: null,
    experimental_hostId: hostId,
  };
  const read = vi.fn(() => ({
    content,
    contentEncoding: "utf8",
    sizeBytes: Buffer.byteLength(content),
    sha256: "fixture-sha",
  }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "monaco-editor",
    sdk: { files: { read } },
  });
  try {
    await plugin(bb);
    await expect(
      harness.callRpc("read", { path, source }),
    ).resolves.toMatchObject({ kind: "text", content, absolutePath: path });
    await expect(
      harness.callRpc("read", { path: "example.ts", source }),
    ).rejects.toThrow("Host file paths must be absolute");
    expect(read).toHaveBeenCalledExactlyOnceWith({ hostId, rootPath, path });
  } finally {
    await harness.lifecycle.dispose();
  }
});
