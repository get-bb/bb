import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killProcessesReferencingPath } from "./packages/test-helpers/src/process-sweep.js";

const ACTIVE = Symbol.for("@bb/vitest-tmpdir-sandbox");

interface Sandbox {
  root: string;
  previous: string | undefined;
  previousGitConfig: string | undefined;
  references: number;
}

type SandboxHolder = { [ACTIVE]?: Sandbox };

export default function setup(): () => Promise<void> {
  const holder = globalThis as SandboxHolder;
  let sandbox = holder[ACTIVE];
  if (sandbox === undefined) {
    const previous = process.env.TMPDIR;
    const root = mkdtempSync(join(tmpdir(), "bb-vt-"));
    const gitConfig = join(root, "gitconfig");
    writeFileSync(gitConfig, "");
    sandbox = {
      root,
      previous,
      previousGitConfig: process.env.GIT_CONFIG_GLOBAL,
      references: 0,
    };
    holder[ACTIVE] = sandbox;
    process.env.TMPDIR = sandbox.root;
    process.env.GIT_CONFIG_GLOBAL = gitConfig;
  }
  sandbox.references += 1;
  return async () => {
    const active = holder[ACTIVE];
    if (active === undefined) return;
    active.references -= 1;
    if (active.references > 0) return;
    delete holder[ACTIVE];
    if (active.previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = active.previous;
    if (active.previousGitConfig === undefined)
      delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = active.previousGitConfig;
    await killProcessesReferencingPath(active.root);
    rmSync(active.root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  };
}
