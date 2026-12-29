import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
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
    await startPlugin(plugin, { bb });
    await expect(
      harness.callRpc("read", { path, source }),
    ).resolves.toMatchObject({ kind: "text", content, absolutePath: path });
    await expect(
      harness.callRpc("read", { path: "example.ts", source }),
    ).rejects.toThrow("Host file paths must be absolute");
    expect(read).toHaveBeenCalledExactlyOnceWith({
      hostId,
      rootPath,
      path,
      signal: expect.any(AbortSignal),
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("lists an explicit host file's folder on that host", async () => {
  const source = {
    kind: "host",
    environmentId: null,
    projectId: null,
    threadId: null,
    experimental_hostId: "editor-test-host",
  };
  const listPaths = vi.fn(() => ({
    paths: [{ path: "example.ts", kind: "file" }],
    truncated: false,
  }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "monaco-editor",
    sdk: { files: { listPaths } },
  });
  try {
    await startPlugin(plugin, { bb });
    await expect(
      harness.callRpc("tree", { path: "/fixture/project/example.ts", source }),
    ).resolves.toEqual({
      root: "/fixture/project",
      entries: [{ path: "example.ts", kind: "file" }],
      truncated: false,
    });
    expect(listPaths).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        hostId: "editor-test-host",
        path: "/fixture/project",
      }),
    );
  } finally {
    await harness.lifecycle.dispose();
  }
});
