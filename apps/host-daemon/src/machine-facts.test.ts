import { describe, expect, it, vi } from "vitest";
import { classifyMachineKind } from "@bb/domain";
import {
  createMachineFactsReader,
  parseOsRelease,
  parseWindowsProbe,
  readMachineFacts,
  type MachineProbeIo,
} from "./machine-facts.js";

interface FakeMachine {
  files?: Record<string, string>;
  dirs?: Record<string, string[]>;
  commands?: Record<string, string>;
}

function fakeIo(machine: FakeMachine): MachineProbeIo {
  return {
    async readFile(filePath) {
      return machine.files?.[filePath] ?? null;
    },
    async readDir(dirPath) {
      return machine.dirs?.[dirPath] ?? [];
    },
    async run(command, args) {
      return machine.commands?.[[command, ...args].join(" ")] ?? null;
    },
  };
}

const UBUNTU_OS_RELEASE = `PRETTY_NAME="Ubuntu 26.04.1 LTS"
NAME="Ubuntu"
VERSION_ID="26.04"
ID=ubuntu
ID_LIKE=debian
`;

function omarchyOsRelease(version: string): string {
  return `NAME="Omarchy"\nPRETTY_NAME="Omarchy"\nID=omarchy\nID_LIKE=arch\nVERSION_ID="${version}"\n`;
}

function linuxMachine(options: {
  osRelease: string;
  chassis: string;
  vendor?: string;
  product?: string;
  family?: string;
  supplies?: Record<string, { type: string; scope?: string }>;
  sessionTypes: string[];
  virt?: string;
}): FakeMachine {
  const files: Record<string, string> = {
    "/etc/os-release": options.osRelease,
    "/sys/class/dmi/id/chassis_type": `${options.chassis}\n`,
    "/sys/class/dmi/id/sys_vendor": `${options.vendor ?? "Vendor"}\n`,
    "/sys/class/dmi/id/product_name": `${options.product ?? "Default string"}\n`,
    "/sys/class/dmi/id/product_family": `${options.family ?? "Default string"}\n`,
  };
  for (const [name, supply] of Object.entries(options.supplies ?? {})) {
    files[`/sys/class/power_supply/${name}/type`] = `${supply.type}\n`;
    if (supply.scope !== undefined) {
      files[`/sys/class/power_supply/${name}/scope`] = `${supply.scope}\n`;
    }
  }
  const sessionIds = options.sessionTypes.map((_, index) => String(index + 1));
  return {
    files,
    dirs: { "/sys/class/power_supply": Object.keys(options.supplies ?? {}) },
    commands: {
      "systemd-detect-virt": `${options.virt ?? "none"}\n`,
      "loginctl list-sessions --no-legend": sessionIds
        .map((id) => `${id} 1000 sawyer - 1818 user - no -`)
        .join("\n"),
      [`loginctl show-session ${sessionIds.join(" ")} -p Type --value`]:
        options.sessionTypes.join("\n"),
    },
  };
}

function macMachine(name: string, identifier: string, battery: boolean) {
  return {
    commands: {
      "/usr/sbin/system_profiler SPHardwareDataType -json -detailLevel mini":
        JSON.stringify({
          SPHardwareDataType: [
            {
              _name: "hardware_overview",
              machine_model: identifier,
              machine_name: name,
            },
          ],
        }),
      "/usr/sbin/sysctl -n hw.model": `${identifier}\n`,
      "/usr/sbin/sysctl -n kern.hv_vmm_present": "0\n",
      "/usr/bin/pmset -g batt": battery
        ? "Now drawing from 'AC Power'\n -InternalBattery-0 (id=35192931)\t77%; AC attached; not charging present: true\n"
        : "Now drawing from 'AC Power'\n",
      "/usr/bin/sw_vers -productVersion": "26.6.2\n",
    },
  } satisfies FakeMachine;
}

describe("machine facts from real probes", () => {
  it.each([
    {
      name: "bee: mini PC, no battery, tty sessions only",
      platform: "linux" as const,
      machine: linuxMachine({
        osRelease: UBUNTU_OS_RELEASE,
        chassis: "35",
        vendor: "AZW",
        product: "SER",
        family: "SER",
        sessionTypes: ["unspecified", "tty"],
      }),
      kind: "server",
      os: {
        id: "ubuntu",
        idLike: ["debian"],
        name: "Ubuntu",
        version: "26.04",
      },
    },
    {
      name: "chinamax: mini PC with a Wayland session",
      platform: "linux" as const,
      machine: linuxMachine({
        osRelease: omarchyOsRelease("4.5.0"),
        chassis: "35",
        vendor: "GMKtec",
        product: "K16",
        family: "K16-001",
        sessionTypes: ["wayland", "unspecified"],
      }),
      kind: "desktop",
      os: {
        id: "omarchy",
        idLike: ["arch"],
        name: "Omarchy",
        version: "4.5.0",
      },
    },
    {
      name: "omarchy: desktop whose only battery is a game controller's",
      platform: "linux" as const,
      machine: linuxMachine({
        osRelease: omarchyOsRelease("4.6.0"),
        chassis: "3",
        vendor: "ASRock",
        product: "B850M-X WiFi R2.0",
        supplies: { "gip0.0": { type: "Battery", scope: "Device" } },
        sessionTypes: ["wayland", "unspecified"],
      }),
      kind: "desktop",
      os: {
        id: "omarchy",
        idLike: ["arch"],
        name: "Omarchy",
        version: "4.6.0",
      },
    },
    {
      name: "asus: notebook chassis with BAT0",
      platform: "linux" as const,
      machine: linuxMachine({
        osRelease: omarchyOsRelease("4.6.0"),
        chassis: "10",
        vendor: "ASUSTeK COMPUTER INC.",
        product: "ROG Zephyrus G14 GA401IV_GA401IV",
        family: "ROG Zephyrus G14",
        supplies: {
          AC0: { type: "Mains" },
          BAT0: { type: "Battery" },
          "ucsi-source-psy-USBC000:001": { type: "USB", scope: "System" },
        },
        sessionTypes: ["wayland", "unspecified"],
      }),
      kind: "laptop",
      model: "ROG Zephyrus G14",
      os: {
        id: "omarchy",
        idLike: ["arch"],
        name: "Omarchy",
        version: "4.6.0",
      },
    },
    {
      name: "MacBook Pro",
      platform: "darwin" as const,
      machine: macMachine("MacBook Pro", "Mac16,6", true),
      kind: "laptop",
      model: "MacBook Pro",
      os: { id: null, idLike: [], name: "macOS", version: "26.6.2" },
    },
    {
      name: "MacBook Air",
      platform: "darwin" as const,
      machine: macMachine("MacBook Air", "Mac14,2", true),
      kind: "laptop",
      model: "MacBook Air",
      os: { id: null, idLike: [], name: "macOS", version: "26.6.2" },
    },
  ])("$name", async ({ platform, machine, kind, os, ...rest }) => {
    const facts = await readMachineFacts(platform, fakeIo(machine));
    expect(facts).not.toBeNull();
    expect(classifyMachineKind(facts!)).toBe(kind);
    expect(facts!.os).toMatchObject(os);
    if ("model" in rest) expect(facts!.model).toBe(rest.model);
  });
});

describe("machine facts edge cases", () => {
  it("a Mac mini is a desktop, never a server", async () => {
    const facts = await readMachineFacts(
      "darwin",
      fakeIo(macMachine("Mac mini", "Mac16,10", false)),
    );
    expect(classifyMachineKind(facts!)).toBe("desktop");
  });

  it("a macOS VM is cloud", async () => {
    const facts = await readMachineFacts(
      "darwin",
      fakeIo(macMachine("Apple Virtual Machine 1", "VirtualMac2,1", false)),
    );
    expect(facts!.virtualization).toBe("apple-virtualization");
    expect(classifyMachineKind(facts!)).toBe("cloud");
  });

  it("a KVM guest is cloud", async () => {
    const machine = linuxMachine({
      osRelease: UBUNTU_OS_RELEASE,
      chassis: "1",
      vendor: "QEMU",
      product: "Standard PC (Q35 + ICH9, 2009)",
      sessionTypes: [],
      virt: "kvm",
    });
    const facts = await readMachineFacts("linux", fakeIo(machine));
    expect(facts!.virtualization).toBe("kvm");
    expect(classifyMachineKind(facts!)).toBe("cloud");
  });

  it("falls back to DMI vendors without systemd-detect-virt", async () => {
    const machine = linuxMachine({
      osRelease: UBUNTU_OS_RELEASE,
      chassis: "1",
      vendor: "Amazon EC2",
      product: "m7i.large",
      sessionTypes: [],
    });
    delete machine.commands!["systemd-detect-virt"];
    const facts = await readMachineFacts("linux", fakeIo(machine));
    expect(facts!.virtualization).toBe("amazon");
  });

  it("a rack-mount chassis is a server even with a graphical session", async () => {
    const machine = linuxMachine({
      osRelease: UBUNTU_OS_RELEASE,
      chassis: "23",
      sessionTypes: ["x11"],
    });
    const facts = await readMachineFacts("linux", fakeIo(machine));
    expect(classifyMachineKind(facts!)).toBe("server");
  });

  it("re-reads graphical sessions on every read but probes hardware once", async () => {
    const machine = linuxMachine({
      osRelease: UBUNTU_OS_RELEASE,
      chassis: "3",
      sessionTypes: ["tty"],
    });
    const io = fakeIo(machine);
    const readFile = vi.spyOn(io, "readFile");
    const reader = createMachineFactsReader({
      platform: "linux",
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      io,
    });
    expect(classifyMachineKind((await reader.read())!)).toBe("server");
    const hardwareReads = readFile.mock.calls.length;
    machine.commands!["loginctl show-session 1 -p Type --value"] = "wayland";
    expect(classifyMachineKind((await reader.read())!)).toBe("desktop");
    expect(readFile.mock.calls.length).toBe(hardwareReads);
  });

  it("does not wait for a slow probe longer than the session-open budget", async () => {
    const reader = createMachineFactsReader({
      platform: "linux",
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      io: {
        readFile: () => new Promise(() => {}),
        readDir: async () => [],
        run: async () => null,
      },
      waitMs: 10,
    });
    await expect(reader.read()).resolves.toBeNull();
  });

  it("WSL reports its distro and no hardware", async () => {
    const machine = linuxMachine({
      osRelease: UBUNTU_OS_RELEASE,
      chassis: "10",
      supplies: { BAT0: { type: "Battery" } },
      sessionTypes: [],
      virt: "wsl",
    });
    const facts = await readMachineFacts("wsl", fakeIo(machine));
    expect(facts).toMatchObject({
      os: { family: "linux", id: "ubuntu" },
      chassisType: null,
      internalBattery: null,
      virtualization: null,
      graphicalSession: null,
    });
    expect(classifyMachineKind(facts!)).toBe("desktop");
  });
});

describe("parseOsRelease", () => {
  it("reads quoted values, ID_LIKE lists and rolling releases", () => {
    expect(
      parseOsRelease(
        'NAME="openSUSE Tumbleweed"\nID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"\nBUILD_ID=20261204\n',
      ),
    ).toEqual({
      family: "linux",
      id: "opensuse-tumbleweed",
      idLike: ["opensuse", "suse"],
      name: "openSUSE Tumbleweed",
      version: "20261204",
    });
    expect(
      parseOsRelease("NAME='Arch Linux'\nID=arch\nBUILD_ID=rolling\n"),
    ).toEqual({
      family: "linux",
      id: "arch",
      idLike: [],
      name: "Arch Linux",
      version: "rolling",
    });
  });
});

describe("parseWindowsProbe", () => {
  it.each([
    {
      name: "a notebook",
      probe: {
        chassis: [10],
        batteries: 1,
        manufacturer: "ASUSTeK COMPUTER INC.",
        model: "ROG Zephyrus G14 GA402RJ",
        caption: "Microsoft Windows 11 Pro",
        version: "10.0.26100",
        productType: 1,
      },
      kind: "laptop",
    },
    {
      name: "a tower",
      probe: {
        chassis: 3,
        batteries: 0,
        manufacturer: "Micro-Star International Co., Ltd.",
        model: "MS-7D25",
        caption: "Microsoft Windows 11 Home",
        version: "10.0.26100",
        productType: 1,
      },
      kind: "desktop",
    },
    {
      name: "Windows Server",
      probe: {
        chassis: [3],
        batteries: 0,
        manufacturer: "Dell Inc.",
        model: "PowerEdge T150",
        caption: "Microsoft Windows Server 2025 Standard",
        version: "10.0.26100",
        productType: 3,
      },
      kind: "server",
    },
    {
      name: "a Hyper-V guest",
      probe: {
        chassis: [3],
        batteries: 0,
        manufacturer: "Microsoft Corporation",
        model: "Virtual Machine",
        caption: "Microsoft Windows 11 Enterprise",
        version: "10.0.26100",
        productType: 1,
      },
      kind: "cloud",
    },
  ])("classifies $name", ({ probe, kind }) => {
    const facts = parseWindowsProbe(JSON.stringify(probe));
    expect(facts?.os?.family).toBe("windows");
    expect(classifyMachineKind(facts!)).toBe(kind);
  });

  it("drops the Microsoft prefix from the OS name", () => {
    expect(
      parseWindowsProbe(
        JSON.stringify({ caption: "Microsoft Windows 11 Pro", productType: 1 }),
      )?.os?.name,
    ).toBe("Windows 11 Pro");
  });

  it("answers null for output that is not JSON", () => {
    expect(parseWindowsProbe("Get-CimInstance : Access denied")).toBeNull();
  });
});
