import { readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { inspectWorkspaceProcesses } from "./workspace-processes.js";

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(),
  readdir: vi.fn(),
  readlink: vi.fn(),
  realpath: vi.fn(),
  stat: vi.fn(),
}));
afterEach(() => vi.resetAllMocks());

it.skipIf(process.platform !== "linux")(
  "finds same-user cwd and mapped paths without treating sibling paths or shared inodes as workspace use",
  async () => {
    const uid = process.getuid!();
    vi.mocked(realpath).mockResolvedValue("/workspace");
    vi.mocked(readdir).mockResolvedValue([
      "101",
      "102",
      "103",
      "104",
      "105",
      "106",
      "107",
      "self",
    ] as never);
    vi.mocked(readFile).mockImplementation(async (file) => {
      const name = String(file);
      if (name === "/proc/self/cgroup")
        return "0::/system.slice/bb-host-daemon.service\n";
      if (name.endsWith("/status"))
        return `State:\tS (sleeping)\nUid:\t${name.includes("/106/") ? uid + 1 : uid}\t${uid + 1}\t${uid + 1}\t${uid + 1}\n`;
      const mapped = name.includes("/102/")
        ? "/workspace/lib.so (deleted)"
        : name.includes("/107/")
          ? "/workspace/a\\040b.so"
          : "/production/lib.so";
      return `1000-2000 r-xp 00000000 08:01 123 ${mapped}\n`;
    });
    vi.mocked(readlink).mockImplementation(async (file) =>
      String(file).includes("/101/")
        ? "/workspace (deleted)"
        : String(file).includes("/103/")
          ? "/workspace-other"
          : String(file).includes("/105/") || String(file).includes("/106/")
            ? "/workspace/subdir"
            : "/elsewhere",
    );
    expect(await inspectWorkspaceProcesses("/workspace-alias")).toEqual({
      supported: true,
      pids: [101, 102, 105, 107],
      unreadable: [],
      daemonCgroup: "/system.slice/bb-host-daemon.service",
    });
  },
);

it.skipIf(process.platform !== "linux")(
  "reports unreadable same-user processes without their facts when nothing else is readable, and tolerates an exited process",
  async () => {
    const uid = process.getuid!();
    vi.mocked(realpath).mockResolvedValue("/workspace");
    vi.mocked(readdir).mockResolvedValue(["201", "202", "203"] as never);
    vi.mocked(readFile).mockImplementation(async (file) => {
      if (String(file).includes("/203/"))
        throw Object.assign(new Error("gone"), { code: "ENOENT" });
      if (String(file).endsWith("/status"))
        return `State:\tS\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`;
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    vi.mocked(readlink).mockImplementation(async (file) => {
      if (String(file).includes("/201/"))
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      return "/elsewhere";
    });
    vi.mocked(stat).mockRejectedValue(
      Object.assign(new Error("gone"), { code: "ENOENT" }),
    );
    const none = { comm: null, cmdline: null, cgroup: null, startTime: null };
    expect(await inspectWorkspaceProcesses("/workspace")).toEqual({
      supported: true,
      pids: [],
      unreadable: [
        { pid: 201, ...none },
        { pid: 202, ...none },
      ],
      daemonCgroup: null,
    });
  },
);

it.skipIf(process.platform !== "linux")(
  "names an unreadable process by its readable comm, cmdline, cgroup and start time",
  async () => {
    const uid = process.getuid!();
    vi.mocked(realpath).mockResolvedValue("/workspace");
    vi.mocked(readdir).mockResolvedValue(["1042", "1046"] as never);
    vi.mocked(readFile).mockImplementation(async (file) => {
      const name = String(file);
      if (name === "/proc/self/cgroup")
        return "0::/system.slice/bb-host-daemon.service\n";
      if (name.endsWith("/status"))
        return `State:\tS\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`;
      if (name.includes("/1042/")) {
        if (name.endsWith("/comm")) return "systemd\n";
        if (name.endsWith("/cmdline"))
          return "/usr/lib/systemd/systemd\0--user\0";
        if (name.endsWith("/cgroup"))
          return "0::/user.slice/user-1000.slice/user@1000.service/init.scope\n";
        if (name.endsWith("/stat"))
          return "1042 (systemd) S 1 1042 1042 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 4731 1000 100 18446744073709551615\n";
      }
      if (name.includes("/1046/")) {
        if (name.endsWith("/comm")) return "(sd-pam)\n";
        if (name.endsWith("/cmdline")) return "(sd-pam)\0";
        if (name.endsWith("/cgroup"))
          return "12:cpu:/legacy\n0::/user.slice/user-1000.slice/user@1000.service/init.scope\n";
        if (name.endsWith("/stat"))
          return "1046 (we ) ird) ) S 1042 1042 1042 0 -1 4194560 10 0 0 0 0 0 0 0 20 0 1 0 4735 1000 100 1\n";
      }
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    vi.mocked(readlink).mockRejectedValue(
      Object.assign(new Error("denied"), { code: "EACCES" }),
    );
    expect(await inspectWorkspaceProcesses("/workspace")).toEqual({
      supported: true,
      pids: [],
      unreadable: [
        {
          pid: 1042,
          comm: "systemd",
          cmdline: "/usr/lib/systemd/systemd --user",
          cgroup: "/user.slice/user-1000.slice/user@1000.service/init.scope",
          startTime: "4731",
        },
        {
          pid: 1046,
          comm: "(sd-pam)",
          cmdline: "(sd-pam)",
          cgroup: "/user.slice/user-1000.slice/user@1000.service/init.scope",
          startTime: "4735",
        },
      ],
      daemonCgroup: "/system.slice/bb-host-daemon.service",
    });
  },
);

it.skipIf(process.platform !== "linux")(
  "reports no cgroup when only a legacy hierarchy is mounted",
  async () => {
    const uid = process.getuid!();
    vi.mocked(realpath).mockResolvedValue("/workspace");
    vi.mocked(readdir).mockResolvedValue(["501"] as never);
    vi.mocked(readFile).mockImplementation(async (file) => {
      const name = String(file);
      if (name.endsWith("/status"))
        return `State:\tS\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`;
      if (name.endsWith("/cgroup")) return "12:cpu:/legacy\n";
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    vi.mocked(readlink).mockRejectedValue(
      Object.assign(new Error("denied"), { code: "EACCES" }),
    );
    const inspection = await inspectWorkspaceProcesses("/workspace");
    expect(inspection.daemonCgroup).toBeNull();
    expect(inspection.unreadable[0]?.cgroup).toBeNull();
  },
);

it.skipIf(process.platform === "linux" || process.platform === "darwin")(
  "refuses recovery where process inspection is unsupported",
  async () => {
    expect(await inspectWorkspaceProcesses("/workspace")).toEqual({
      supported: false,
      pids: [],
      unreadable: [],
      daemonCgroup: null,
    });
  },
);

it.skipIf(process.platform !== "linux").each([
  ["/literal\\040name", "/literal\\040name/lib.so", "/elsewhere"],
  ["/literal\\012name", "/literal\\012name/lib.so", "/elsewhere"],
  ["/newline\nname", "/newline\\012name/lib.so", "/elsewhere"],
  ["/workspace (deleted)", "/elsewhere/lib.so", "/workspace (deleted)"],
])(
  "preserves ambiguous proc pathnames for %s",
  async (workspace, mapped, cwd) => {
    const uid = process.getuid!();
    vi.mocked(realpath).mockResolvedValue(workspace);
    vi.mocked(readdir).mockResolvedValue(["301"] as never);
    vi.mocked(readFile).mockImplementation(async (file) =>
      String(file).endsWith("/status")
        ? `State:\tS\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`
        : `1000-2000 r-xp 00000000 08:01 123 ${mapped}\n`,
    );
    vi.mocked(readlink).mockResolvedValue(cwd);
    expect(await inspectWorkspaceProcesses(workspace)).toEqual({
      supported: true,
      pids: [301],
      unreadable: [],
      daemonCgroup: null,
    });
  },
);
