import { mapFilesConcurrently } from "@bb/file-transfer";
import { execHostFileCallback } from "@bb/process-utils";
import { readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { HostDaemonLogger } from "./logger.js";
import { windowsWorkspacePids } from "./workspace-processes-windows.js";

function missing(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ESRCH")
  );
}

async function canonicalPath(value: string): Promise<string> {
  try {
    return await realpath(value);
  } catch (error) {
    if (!missing(error)) throw error;
    const parent = path.dirname(value);
    if (parent === value) throw error;
    return path.join(await canonicalPath(parent), path.basename(value));
  }
}

function underWorkspace(value: string, workspace: string): boolean {
  const normalized = value.replace(/ \(deleted\)$/, "");
  return [value, normalized].some(
    (candidate) =>
      candidate === workspace || candidate.startsWith(workspace + path.sep),
  );
}

interface WorkspaceProcessInspection {
  supported: boolean;
  pids: number[];
  unreadablePids: number[];
}

function unsupported(): WorkspaceProcessInspection {
  return { supported: false, pids: [], unreadablePids: [] };
}

export async function inspectWorkspaceProcesses(
  workspacePath: string,
  logger?: Pick<HostDaemonLogger, "warn">,
): Promise<WorkspaceProcessInspection> {
  if (process.platform === "win32") {
    try {
      const pids = await windowsWorkspacePids(workspacePath);
      return { supported: true, pids, unreadablePids: [] };
    } catch (error) {
      logger?.warn(
        { workspacePath, error },
        "Windows workspace process inspection failed",
      );
      return unsupported();
    }
  }
  if (process.getuid === undefined) return unsupported();
  if (process.platform === "linux")
    return inspectLinux(workspacePath, process.getuid());
  if (process.platform === "darwin")
    return inspectDarwin(workspacePath, process.getuid());
  return unsupported();
}

interface Mount {
  id: string;
  device: string;
  root: string;
  mountPoint: string;
}

interface FileLocation {
  device: string;
  path: string;
}

interface MountView {
  namespace: string;
  rootMountId: string | undefined;
  workspace: FileLocation;
}

function unescapeMountField(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

export function parseMountInfo(text: string): Mount[] | null {
  const mounts: Mount[] = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const [id, , device, root, mountPoint] = line.split(" ");
    if (
      id === undefined ||
      !/^\d+$/.test(id) ||
      device === undefined ||
      !/^\d+:\d+$/.test(device) ||
      root === undefined ||
      mountPoint === undefined
    )
      return null;
    mounts.push({
      id,
      device,
      root: unescapeMountField(root),
      mountPoint: unescapeMountField(mountPoint),
    });
  }
  return mounts.length === 0 ? null : mounts;
}

function within(child: string, parent: string): boolean {
  return parent === "/"
    ? child.startsWith("/")
    : child === parent || child.startsWith(parent + "/");
}

export function locateInMounts(
  value: string,
  mounts: Mount[],
): FileLocation | null {
  let best: Mount | null = null;
  for (const mount of mounts)
    if (
      within(value, mount.mountPoint) &&
      (best === null || mount.mountPoint.length >= best.mountPoint.length)
    )
      best = mount;
  if (best === null) return null;
  const rest =
    best.mountPoint === "/"
      ? value === "/"
        ? ""
        : value
      : value.slice(best.mountPoint.length);
  const prefix = best.root === "/" ? "" : best.root;
  return { device: best.device, path: prefix + rest || "/" };
}

function rootMountId(mounts: Mount[]): string | undefined {
  return mounts.filter((mount) => mount.mountPoint === "/").at(-1)?.id;
}

export function mountsExposeWorkspace(
  mounts: Mount[],
  workspace: FileLocation,
): boolean {
  return mounts.some(
    (mount) =>
      mount.device === workspace.device &&
      (within(workspace.path, mount.root) ||
        within(mount.root, workspace.path)),
  );
}

async function ownMountView(workspace: string): Promise<MountView | null> {
  try {
    const namespace = await readlink("/proc/self/ns/mnt");
    if (!/^mnt:\[\d+\]$/.test(namespace)) return null;
    const mounts = parseMountInfo(
      await readFile("/proc/self/mountinfo", "utf8"),
    );
    if (mounts === null) return null;
    const location = locateInMounts(workspace, mounts);
    return location === null
      ? null
      : { namespace, rootMountId: rootMountId(mounts), workspace: location };
  } catch {
    return null;
  }
}

async function readProcessMounts(directory: string): Promise<Mount[] | null> {
  return parseMountInfo(await readFile(`${directory}/mountinfo`, "utf8"));
}

async function uninspectableAwayFromWorkspace(
  directory: string,
  view: MountView,
): Promise<boolean> {
  const mounts = await readProcessMounts(directory);
  if (mounts === null) return false;
  return (
    (view.rootMountId !== undefined &&
      rootMountId(mounts) === view.rootMountId) ||
    !mountsExposeWorkspace(mounts, view.workspace)
  );
}

async function usesWorkspaceFromOtherNamespace(
  directory: string,
  paths: string[],
  view: MountView,
): Promise<boolean | null> {
  const mounts = await readProcessMounts(directory);
  if (mounts === null) return null;
  return paths.some((value) => {
    const location = locateInMounts(value.replace(/ \(deleted\)$/, ""), mounts);
    return (
      location !== null &&
      location.device === view.workspace.device &&
      within(location.path, view.workspace.path)
    );
  });
}

async function inspectLinux(
  workspacePath: string,
  uid: number,
): Promise<WorkspaceProcessInspection> {
  const workspace = await canonicalPath(path.resolve(workspacePath));
  const view = await ownMountView(workspace);
  const pids = (await readdir("/proc"))
    .filter((entry) => /^\d+$/.test(entry))
    .map(Number);
  const outcomes = await mapFilesConcurrently(pids, (pid) =>
    inspectLinuxProcess(pid, { uid, view, workspace }),
  );
  return {
    supported: true,
    pids: pids.filter((_, index) => outcomes[index] === "uses-workspace"),
    unreadablePids: pids.filter((_, index) => outcomes[index] === "unreadable"),
  };
}

async function inspectLinuxProcess(
  pid: number,
  args: { uid: number; view: MountView | null; workspace: string },
): Promise<"uses-workspace" | "unreadable" | null> {
  const { uid, view, workspace } = args;
  const directory = `/proc/${pid}`;
  try {
    const status = await readFile(`${directory}/status`, "utf8");
    const uids = status.match(/^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m);
    if (uids === null) return "unreadable";
    if (!uids.slice(1).some((value) => Number(value) === uid)) return null;
    if (/^State:\s+[ZX]/m.test(status)) return null;
    let cwd: string;
    let maps: string;
    try {
      cwd = await readlink(`${directory}/cwd`);
      maps = await readFile(`${directory}/maps`, "utf8");
    } catch (error) {
      if (missing(error)) throw error;
      if (Number(uids[2]) !== uid) return null;
      if (
        view !== null &&
        (await uninspectableAwayFromWorkspace(directory, view))
      )
        return null;
      throw error;
    }
    const mappedPaths = maps.split("\n").flatMap((line) => {
      const match = line.match(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(\/.*)$/);
      return match === null ? [] : [match[1]!];
    });
    const namespace =
      view === null
        ? null
        : await readlink(`${directory}/ns/mnt`).catch(() => null);
    if (view !== null && namespace !== null && namespace !== view.namespace) {
      const uses = await usesWorkspaceFromOtherNamespace(
        directory,
        [cwd, ...mappedPaths.map((value) => value.replace(/\\012/g, "\n"))],
        view,
      );
      if (uses === null) return "unreadable";
      return uses ? "uses-workspace" : null;
    }
    return underWorkspace(cwd, workspace) ||
      mappedPaths.some((value) =>
        underWorkspace(value, workspace.replace(/\n/g, "\\012")),
      )
      ? "uses-workspace"
      : null;
  } catch (error) {
    if (missing(error)) {
      try {
        await stat(directory);
      } catch (gone) {
        if (missing(gone)) return null;
      }
    }
    return "unreadable";
  }
}

const DARWIN_INSPECTION_TIMEOUT_MS = 30_000;

function runDarwinTool(
  command: string,
  args: string[],
): Promise<string | null> {
  return new Promise((resolve) => {
    execHostFileCallback(
      command,
      args,
      {
        encoding: "latin1",
        env: { ...process.env, LC_ALL: "C" },
        timeout: DARWIN_INSPECTION_TIMEOUT_MS,
        maxBuffer: 512 * 1024 * 1024,
      },
      (error, stdout) => {
        if (error === null) resolve(stdout);
        else if (error.code === 1 && !error.killed && error.signal === null)
          resolve(stdout);
        else resolve(null);
      },
    );
  });
}

interface DarwinProcess {
  pid: number;
  effectiveUid: number;
  exiting: boolean;
}

async function listDarwinProcesses(
  uid: number,
  pids?: number[],
): Promise<DarwinProcess[] | null> {
  const output = await runDarwinTool("/bin/ps", [
    ...(pids === undefined ? ["-ax"] : ["-p", pids.join(",")]),
    "-o",
    "pid=,uid=,ruid=,svuid=,stat=",
  ]);
  if (output === null) return null;
  return output.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)/);
    if (match === null || match[5]!.startsWith("Z")) return [];
    const uids = [match[2], match[3], match[4]].map(Number);
    if (!uids.includes(uid)) return [];
    return [
      {
        pid: Number(match[1]),
        effectiveUid: uids[0]!,
        exiting: match[5]!.slice(1).includes("E"),
      },
    ];
  });
}

const LSOF_ESCAPES: Record<number, string> = {
  0x08: "\\b",
  0x09: "\\t",
  0x0a: "\\n",
  0x0c: "\\f",
  0x0d: "\\r",
  0x5c: "\\\\",
};

function lsofName(value: string): string {
  let name = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const escaped = LSOF_ESCAPES[byte];
    if (escaped !== undefined) name += escaped;
    else if (byte < 0x20) name += `^${String.fromCharCode(byte + 0x40)}`;
    else if (byte < 0x7f) name += String.fromCharCode(byte);
    else name += `\\x${byte.toString(16).padStart(2, "0")}`;
  }
  return name;
}

async function inspectDarwin(
  workspacePath: string,
  uid: number,
): Promise<WorkspaceProcessInspection> {
  const workspace = lsofName(await canonicalPath(path.resolve(workspacePath)));
  const candidates = await listDarwinProcesses(uid);
  if (candidates === null) return unsupported();
  if (candidates.length === 0)
    return { supported: true, pids: [], unreadablePids: [] };
  const output = await runDarwinTool("/usr/sbin/lsof", [
    "-n",
    "-P",
    "-w",
    "-a",
    "-d",
    "cwd,txt",
    "-F",
    "pfn",
    "-p",
    candidates.map((candidate) => candidate.pid).join(","),
  ]);
  if (output === null) return unsupported();
  const inspected = new Set<number>();
  const pids = new Set<number>();
  let pid: number | null = null;
  let descriptor = "";
  for (const line of output.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) pid = Number(value);
    else if (line.startsWith("f")) descriptor = value;
    else if (line.startsWith("n") && pid !== null) {
      if (descriptor === "cwd") inspected.add(pid);
      if (value === workspace || value.startsWith(workspace + path.sep))
        pids.add(pid);
    }
  }
  const uninspected = candidates
    .map((candidate) => candidate.pid)
    .filter((candidate) => !inspected.has(candidate));
  const remaining =
    uninspected.length === 0 ? [] : await listDarwinProcesses(uid, uninspected);
  const unreadablePids =
    remaining === null
      ? uninspected
      : remaining
          .filter(
            (candidate) => candidate.effectiveUid === uid && !candidate.exiting,
          )
          .map((candidate) => candidate.pid);
  return {
    supported: true,
    pids: [...pids].sort((a, b) => a - b),
    unreadablePids: unreadablePids.sort((a, b) => a - b),
  };
}
