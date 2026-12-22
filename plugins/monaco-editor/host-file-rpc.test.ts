import { experimental_BbHttpError as BbHttpError } from "@get-bb/plugin-sdk";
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
    await plugin(bb);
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

it("uses the host-resolved parent for file operations but keeps the logical editor paths", async () => {
  const hostId = "editor-test-host";
  const alias = "/fixture/alias";
  const directory = "/fixture/physical";
  const path = alias + "/note.txt";
  const source = {
    kind: "host",
    environmentId: null,
    projectId: null,
    threadId: null,
    experimental_hostId: hostId,
  };
  const browse = vi.fn(() => ({ directory }));
  const invalid = new BbHttpError({
    status: 400,
    code: "invalid_path",
    body: null,
    message: "Rejected directory",
  });
  const read = vi.fn().mockRejectedValueOnce(invalid).mockResolvedValue({
    content: "before",
    contentEncoding: "utf8",
    sizeBytes: 6,
    sha256: "original",
  });
  const listPaths = vi
    .fn()
    .mockRejectedValueOnce(invalid)
    .mockResolvedValue({
      paths: [{ path: "note.txt", kind: "file" }],
      truncated: false,
    });
  const write = vi.fn().mockRejectedValueOnce(invalid).mockResolvedValue({
    outcome: "written",
    sha256: "updated",
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "monaco-editor",
    sdk: { hosts: { directory: browse }, files: { read, listPaths, write } },
  });
  try {
    await plugin(bb);
    await expect(
      harness.callRpc("read", { source, path }),
    ).resolves.toMatchObject({
      content: "before",
      absolutePath: path,
      relativePath: "note.txt",
    });
    expect(browse).toHaveBeenCalledWith({ hostId, path: alias });
    expect(read).toHaveBeenLastCalledWith({
      hostId,
      path,
      rootPath: directory,
    });
    await expect(
      harness.callRpc("tree", { source, path }),
    ).resolves.toMatchObject({
      root: alias,
      entries: [{ path: "note.txt", kind: "file" }],
    });
    expect(listPaths).toHaveBeenLastCalledWith(
      expect.objectContaining({ hostId, path: directory }),
    );
    const edit = { content: "after", expectedSha256: "original" };
    await expect(
      harness.callRpc("write", { source, path, ...edit }),
    ).resolves.toMatchObject({
      outcome: "written",
    });
    expect(write).toHaveBeenLastCalledWith({
      hostId,
      path,
      rootPath: directory,
      ...edit,
      contentEncoding: "utf8",
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("does not reinterpret a rejected storage boundary as a host file parent", async () => {
  const directory = vi.fn();
  const read = vi.fn().mockRejectedValue(
    new BbHttpError({
      status: 400,
      code: "invalid_path",
      body: null,
      message: "Outside root",
    }),
  );
  const { bb, harness } = createFakePluginHost({
    pluginId: "monaco-editor",
    sdk: {
      hosts: { directory },
      threads: {
        storageLocation: () => ({
          hostId: "storage",
          storageRootPath: "/fixture/store",
        }),
      },
      files: { read },
    },
  });
  try {
    await plugin(bb);
    await expect(
      harness.callRpc("read", {
        path: "note.txt",
        source: {
          kind: "thread-storage",
          threadId: "thread",
          environmentId: null,
          projectId: null,
        },
      }),
    ).rejects.toThrow("Outside root");
    expect(directory).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    await harness.lifecycle.dispose();
  }
});
