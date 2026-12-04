import { expect, it } from "vitest";
import { selectUserShell } from "../src/index.js";

const executable = (paths: string[]) => async (filePath: string) =>
  paths.includes(filePath);

it.each([
  {
    name: "SHELL wins over the account shell",
    env: { SHELL: "/usr/local/bin/zsh" },
    accountShell: "/opt/homebrew/bin/fish",
    installed: ["/usr/local/bin/zsh", "/opt/homebrew/bin/fish", "/bin/zsh"],
    expected: "/usr/local/bin/zsh",
  },
  {
    name: "unset SHELL falls back to the account shell",
    env: {},
    accountShell: "/opt/homebrew/bin/fish",
    installed: ["/opt/homebrew/bin/fish", "/bin/zsh", "/bin/bash"],
    expected: "/opt/homebrew/bin/fish",
  },
  {
    name: "blank SHELL falls back to the account shell",
    env: { SHELL: "  " },
    accountShell: "/bin/sh",
    installed: ["/bin/sh", "/bin/zsh"],
    expected: "/bin/sh",
  },
  {
    name: "non-executable SHELL falls back to the account shell",
    env: { SHELL: "/missing/shell" },
    accountShell: "/opt/homebrew/bin/fish",
    installed: ["/opt/homebrew/bin/fish", "/bin/zsh"],
    expected: "/opt/homebrew/bin/fish",
  },
  {
    name: "unreadable account shell falls back to zsh",
    env: {},
    accountShell: null,
    installed: ["/bin/zsh", "/bin/bash", "/bin/sh"],
    expected: "/bin/zsh",
  },
  {
    name: "non-executable account shell falls back to bash without zsh",
    env: {},
    accountShell: "/missing/fish",
    installed: ["/bin/bash", "/bin/sh"],
    expected: "/bin/bash",
  },
  {
    name: "nothing executable still returns sh",
    env: {},
    accountShell: null,
    installed: [],
    expected: "/bin/sh",
  },
])("$name", async ({ env, accountShell, installed, expected }) => {
  await expect(
    selectUserShell({
      env,
      accountShell,
      isExecutable: executable(installed),
    }),
  ).resolves.toBe(expected);
});
