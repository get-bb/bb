import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execHostFile } from "@bb/process-utils";
import { expect, it, onTestFinished, vi } from "vitest";
import { pickHostFolder } from "./native-folder-picker.js";

vi.mock(import("@bb/process-utils"), async (importOriginal) => ({
  ...(await importOriginal()),
  execHostFile: vi.fn(),
}));

async function select(output: string) {
  vi.mocked(execHostFile).mockResolvedValueOnce({
    stdout: output + "\n",
    stderr: "",
  });
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "darwin" });
  try {
    return await pickHostFolder();
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
  }
}

it("keeps the root path distinct from cancellation", async () => {
  expect(await select("")).toEqual({ path: null });
  expect(await select("/")).toEqual({ path: "/" });
});

async function fixture() {
  const dir = await mkdtemp(join(process.cwd(), ".picker-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

it.skipIf(process.platform === "win32")(
  "prefers a literal colon directory and recovers a missing alias spelling",
  async () => {
    const dir = await fixture();
    const plain = join(dir, "sample tree");
    const literal = plain + ":";
    await mkdir(plain);
    expect(await select(plain + "/")).toEqual({ path: plain });
    await mkdir(literal);
    expect(await select(literal + "/")).toEqual({ path: literal });
    await rm(literal, { recursive: true });
    expect(await select(literal + "/")).toEqual({ path: plain });
  },
);

it.skipIf(process.platform === "win32")(
  "does not silently switch directories when a colon path is a file",
  async () => {
    const dir = await fixture();
    const plain = join(dir, "another");
    await mkdir(plain);
    await writeFile(plain + ":", "");
    await expect(select(plain + ":/")).rejects.toMatchObject({
      code: "folder_picker_failed",
    });
  },
);
