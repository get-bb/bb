import { join } from "node:path";
import { sliceUtf16Head } from "@get-bb/plugin/server";
import {
  experimental_hostToolchain,
  experimental_spawnHostProcess,
} from "@get-bb/plugin-sdk/process";
import { httpError } from "./skills-sh-parse.js";

const SKILLS_INSTALL_TIMEOUT_MS = 120_000;
const MAX_INSTALL_OUTPUT_BYTES = 1_000_000;
const REGISTRY_SKILLS_CLI_VERSION = "1.5.19";

interface DownloadArgs {
  cwd: string;
  packageRef: string;
  skillId: string;
  signal: AbortSignal;
}

interface InstallCommandResult {
  ok: boolean;
  stderr: string;
  stdout: string;
}

function appendBounded(current: string, chunk: unknown): string {
  if (current.length >= MAX_INSTALL_OUTPUT_BYTES) return current;
  return sliceUtf16Head(`${current}${String(chunk)}`, MAX_INSTALL_OUTPUT_BYTES);
}

function registrySkillsCliInvocation(args: Omit<DownloadArgs, "signal">): {
  args: string[];
  command: string;
  options: { cwd: string; env: NodeJS.ProcessEnv };
} {
  const allowedKeys =
    process.platform === "win32"
      ? [
          "PATH",
          "Path",
          "PATHEXT",
          "SYSTEMROOT",
          "SystemRoot",
          "COMSPEC",
          "ComSpec",
          "TEMP",
          "TMP",
          "USERPROFILE",
          "APPDATA",
          "LOCALAPPDATA",
          "ELECTRON_RUN_AS_NODE",
        ]
      : ["PATH", "HOME", "TMPDIR", "ELECTRON_RUN_AS_NODE"];
  const env: NodeJS.ProcessEnv = { DISABLE_TELEMETRY: "1" };
  for (const key of allowedKeys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    command: process.execPath,
    args: [
      experimental_hostToolchain.bundledNpmCli("npx"),
      "-y",
      `skills@${REGISTRY_SKILLS_CLI_VERSION}`,
      "add",
      args.packageRef,
      "--agent",
      "universal",
      "--skill",
      args.skillId,
      "--copy",
      "--yes",
    ],
    options: { cwd: args.cwd, env },
  };
}

async function runRegistrySkillsCli(
  args: DownloadArgs,
): Promise<InstallCommandResult> {
  const invocation = registrySkillsCliInvocation(args);
  return new Promise((resolve) => {
    const child = experimental_spawnHostProcess(
      invocation.command,
      invocation.args,
      invocation.options,
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const stop = () => child.kill("SIGTERM");
    const finish = (result: InstallCommandResult) => {
      if (settled) return;
      settled = true;
      args.signal.removeEventListener("abort", stop);
      resolve(result);
    };
    args.signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, SKILLS_INSTALL_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      stdout = appendBounded(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = appendBounded(stderr, chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      finish({ ok: false, stdout, stderr: stderr || error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish({
        ok: !timedOut && code === 0,
        stdout,
        stderr: timedOut ? "Skill install timed out" : stderr,
      });
    });
  });
}

export async function downloadSkill(args: DownloadArgs): Promise<string> {
  const result = await runRegistrySkillsCli(args);
  if (!result.ok) {
    const detail = result.stderr.trim() || result.stdout.trim();
    throw httpError(
      502,
      "registry_install_failed",
      detail || "Unable to download the skill package",
    );
  }
  return join(args.cwd, ".agents", "skills", args.skillId);
}
