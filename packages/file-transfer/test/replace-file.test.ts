import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createDeferredPromise, makeTempDir } from "@bb/test-helpers";
import { describe, expect, it, vi } from "vitest";
import { replaceFile } from "../src/index.js";

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

describe("replaceFile", () => {
  it("publishes only one of several edits based on the same revision", async () => {
    const dir = await makeTempDir("bb-replace-file-");
    const target = path.join(dir, "note.md");
    await fs.writeFile(target, "original");

    const edits = Array.from({ length: 8 }, (_, i) => "edit " + i);
    const results = await Promise.all(
      edits.map((edit) =>
        replaceFile({
          contents: Buffer.from(edit),
          expectedSha256: sha256("original"),
          path: target,
        }),
      ),
    );

    const winner = await fs.readFile(target, "utf8");
    expect(edits).toContain(winner);
    expect(results).toEqual(
      edits.map((edit) =>
        edit === winner
          ? { outcome: "written", sha256: sha256(edit), sizeBytes: edit.length }
          : { outcome: "conflict", currentSha256: sha256(winner) },
      ),
    );
  });

  it("queues parent preparation and unconditional saves even after a failure", async () => {
    const dir = await makeTempDir("bb-replace-file-");
    const target = path.join(dir, "note.md");
    await fs.writeFile(target, "old");
    const blocked = createDeferredPromise<void>();
    const failed = replaceFile({
      path: target,
      contents: Buffer.from("never"),
      prepareParent: () => blocked.promise,
    });
    const prepare = vi.fn(async () => {});
    const saved = replaceFile({
      path: dir + "/./note.md",
      contents: Buffer.from("new"),
      prepareParent: prepare,
    });
    const stale = replaceFile({
      path: target,
      contents: Buffer.from("stale"),
      expectedSha256: sha256("old"),
    });

    await replaceFile({
      path: path.join(dir, "other"),
      contents: Buffer.from("ok"),
    });
    expect(prepare).not.toHaveBeenCalled();
    blocked.reject(new Error("invalid parent"));
    await expect(failed).rejects.toThrow("invalid parent");
    await expect(saved).resolves.toMatchObject({ outcome: "written" });
    expect(prepare).toHaveBeenCalledOnce();
    await expect(stale).resolves.toEqual({
      outcome: "conflict",
      currentSha256: sha256("new"),
    });
    await expect(fs.readFile(target, "utf8")).resolves.toBe("new");
  });

  it.each(["unconditional", "guarded"])(
    "does not buffer the previous file during %s saves",
    async (kind) => {
      const target = path.join(
        await makeTempDir("bb-replace-file-"),
        "note.md",
      );
      const original = "x".repeat(1024 * 1024);
      await fs.writeFile(target, original);
      const read = vi.spyOn(fs, "readFile");
      try {
        const result = await replaceFile({
          contents: Buffer.from("saved"),
          path: target,
          ...(kind === "guarded" ? { expectedSha256: sha256(original) } : {}),
        });
        expect(result).toEqual({
          outcome: "written",
          sizeBytes: 5,
          sha256: sha256("saved"),
        });
        expect(
          read.mock.calls.filter(([file]) => file === target),
        ).toHaveLength(0);
      } finally {
        read.mockRestore();
      }
      await expect(fs.readFile(target, "utf8")).resolves.toBe("saved");
    },
  );

  it("rechecks the revision if an outside writer changes the file during staging", async () => {
    const dir = await makeTempDir("bb-replace-file-");
    const target = path.join(dir, "note.md");
    await fs.writeFile(target, "original");
    const open = fs.open;
    const staged = vi
      .spyOn(fs, "open")
      .mockImplementationOnce(async (...args) => {
        await fs.writeFile(target, "outside");
        return open(...args);
      });

    try {
      await expect(
        replaceFile({
          path: target,
          contents: Buffer.from("mine"),
          expectedSha256: sha256("original"),
        }),
      ).resolves.toEqual({
        outcome: "conflict",
        currentSha256: sha256("outside"),
      });
    } finally {
      staged.mockRestore();
    }
    await expect(fs.readFile(target, "utf8")).resolves.toBe("outside");
    await expect(fs.readdir(dir)).resolves.toEqual(["note.md"]);
  });

  it("leaves the original file intact when a write fails midway", async () => {
    const dir = await makeTempDir("bb-replace-file-");
    const target = path.join(dir, "note.md");
    await fs.writeFile(target, "original");
    const diskFull = Object.assign(new Error("no space left on device"), {
      code: "ENOSPC",
    });
    const probe = await fs.open(target, "r");
    const fileHandlePrototype: {
      write: (this: unknown, ...args: unknown[]) => Promise<unknown>;
    } = Object.getPrototypeOf(probe);
    await probe.close();
    const originalWriteFile = fs.writeFile;
    const originalHandleWrite = fileHandlePrototype.write;
    vi.spyOn(fs, "writeFile").mockImplementation(async (file, data) => {
      await originalWriteFile(file, String(data).slice(0, 3));
      throw diskFull;
    });
    vi.spyOn(fileHandlePrototype, "write").mockImplementation(async function (
      this: unknown,
      data: unknown,
    ) {
      await originalHandleWrite.call(this, data, 0, 3);
      throw diskFull;
    });

    try {
      await expect(
        replaceFile({ contents: Buffer.from("replacement"), path: target }),
      ).rejects.toBe(diskFull);
    } finally {
      vi.restoreAllMocks();
    }

    await expect(fs.readFile(target, "utf8")).resolves.toBe("original");
    await expect(fs.readdir(dir)).resolves.toEqual(["note.md"]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "overwrites in place without a precondition when the parent directory is not writable",
    async () => {
      const dir = await makeTempDir("bb-replace-file-");
      const lockedDir = path.join(dir, "locked");
      await fs.mkdir(lockedDir);
      const target = path.join(lockedDir, "note.md");
      await fs.writeFile(target, "original");
      await fs.chmod(lockedDir, 0o555);

      try {
        await expect(
          replaceFile({ contents: Buffer.from("replacement"), path: target }),
        ).resolves.toEqual({
          outcome: "written",
          sha256: sha256("replacement"),
          sizeBytes: 11,
        });
      } finally {
        await fs.chmod(lockedDir, 0o755);
      }

      await expect(fs.readFile(target, "utf8")).resolves.toBe("replacement");
      await expect(fs.readdir(lockedDir)).resolves.toEqual(["note.md"]);
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "refuses a revision-checked save rather than overwrite in place in a read-only directory",
    async () => {
      const dir = await makeTempDir("bb-replace-file-");
      const lockedDir = path.join(dir, "locked");
      await fs.mkdir(lockedDir);
      const target = path.join(lockedDir, "note.md");
      await fs.writeFile(target, "original");
      await fs.chmod(lockedDir, 0o555);

      try {
        await expect(
          replaceFile({
            contents: Buffer.from("replacement"),
            expectedSha256: sha256("original"),
            path: target,
          }),
        ).rejects.toMatchObject({ code: "EACCES" });
      } finally {
        await fs.chmod(lockedDir, 0o755);
      }

      await expect(fs.readFile(target, "utf8")).resolves.toBe("original");
    },
  );

  it.skipIf(process.platform === "win32")(
    "applies the process umask to a requested mode on new files",
    async () => {
      const dir = await makeTempDir("bb-replace-file-");
      const target = path.join(dir, "shared.txt");
      const umask = process.umask();

      await replaceFile({
        contents: Buffer.from("hello"),
        mode: 0o666,
        path: target,
      });

      expect((await fs.stat(target)).mode & 0o777).toBe(0o666 & ~umask);
    },
  );

  it("saves files whose names are close to the filesystem limit", async () => {
    const dir = await makeTempDir("bb-replace-file-");
    const target = path.join(dir, `${"n".repeat(240)}.md`);
    await fs.writeFile(target, "original");

    await expect(
      replaceFile({ contents: Buffer.from("replacement"), path: target }),
    ).resolves.toMatchObject({ outcome: "written" });
    await expect(fs.readdir(dir)).resolves.toEqual([path.basename(target)]);
  });
});
