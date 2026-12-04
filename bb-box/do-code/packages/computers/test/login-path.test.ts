import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { joinedPath, loginPath, pathBetweenMarks } from "../src/login-path.ts";

/**
 * A stand-in for someone's shell: a script that is started the way their shell is. It notes
 * how it was asked, prints what a profile might, and hands the command to a real `sh`, so
 * that what is asked is something a shell really answers.
 */
function shell(body: string): { path: string; asked: string } {
  const directory = mkdtempSync(join(tmpdir(), "docode-shell-"));
  const path = join(directory, "shell");
  const asked = join(directory, "asked");
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$1" > '${asked}'\n${body}\n`);
  chmodSync(path, 0o755);
  return { path, asked };
}

describe("pathBetweenMarks", () => {
  it("finds the PATH among whatever else a shell printed", () => {
    expect(
      pathBetweenMarks(
        "motd\n__BB_BOX_PATH__/usr/bin:/home/ada/bin__BB_BOX_PATH__\n",
      ),
    ).toBe("/usr/bin:/home/ada/bin");
    expect(pathBetweenMarks("nothing useful")).toBeUndefined();
    expect(pathBetweenMarks("__BB_BOX_PATH____BB_BOX_PATH__")).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32")("loginPath", () => {
  it("asks a login shell that is interactive, and reads its PATH past what a profile prints", async () => {
    // The profile of this shell adds two directories, as a version manager's lines would.
    const mine = shell(
      `echo "Welcome back"\nPATH="/home/ada/.local/bin:/opt/node/bin:$PATH"\nexport PATH\nexec /bin/sh -c "$2"`,
    );
    const found = await loginPath({ SHELL: mine.path, PATH: "/usr/bin:/bin" });
    expect(found).toBe("/home/ada/.local/bin:/opt/node/bin:/usr/bin:/bin");
    expect(readFileSync(mine.asked, "utf8").trim()).toBe("-ilc");
  });

  it("says nothing of a shell that does not answer, and does not wait for it", async () => {
    const stuck = shell("sleep 30");
    const started = Date.now();
    expect(
      await loginPath(
        { SHELL: stuck.path, PATH: "/usr/bin:/bin" },
        "linux",
        300,
      ),
    ).toBe(undefined);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("says nothing where there is no such shell, or on Windows", async () => {
    expect(
      await loginPath({ SHELL: "/no/such/shell", PATH: "/usr/bin" }),
    ).toBeUndefined();
    expect(
      await loginPath({ SHELL: "/bin/sh", PATH: "/usr/bin" }, "win32"),
    ).toBeUndefined();
  });
});

describe("joinedPath", () => {
  it("keeps the first PATH's order and adds what only the second has", () => {
    expect(
      joinedPath("/home/ada/bin:/usr/bin:/bin", "/usr/bin:/bin:/snap/bin"),
    ).toBe("/home/ada/bin:/usr/bin:/bin:/snap/bin");
    // A directory named twice is named once, and an empty entry (the current directory) not at all.
    expect(joinedPath("/a:/b:/a::", ":/c:/b")).toBe("/a:/b:/c");
    expect(joinedPath("/a:/b", undefined)).toBe("/a:/b");
  });
});
