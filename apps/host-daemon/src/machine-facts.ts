import fs from "node:fs/promises";
import path from "node:path";
import {
  execHostFile,
  sanitizeInheritedChildProcessEnv,
} from "@bb/process-utils";
import type { HostMachineFacts, HostOs } from "@bb/domain";
import type { HostPlatform } from "@bb/host-daemon-contract";
import type { HostDaemonLogger } from "./logger.js";

export interface MachineProbeIo {
  readFile(filePath: string): Promise<string | null>;
  readDir(dirPath: string): Promise<string[] | null>;
  run(command: string, args: readonly string[]): Promise<string | null>;
}

const PROBE_TIMEOUT_MS = 5_000;
const WINDOWS_PROBE_TIMEOUT_MS = 15_000;
const SESSION_OPEN_WAIT_MS = 5_000;

const OS_RELEASE_PATHS = ["/etc/os-release", "/usr/lib/os-release"];
const DMI_DIR = "/sys/class/dmi/id";
const POWER_SUPPLY_DIR = "/sys/class/power_supply";
const GRAPHICAL_SESSION_TYPES = new Set(["wayland", "x11", "mir"]);

const PLACEHOLDER_STRING =
  /^(?:to be filled by o\.?e\.?m\.?|default string|system product name|system manufacturer|not specified|not applicable|none|n\/a|o\.?e\.?m\.?|x+|0+|\s*)$/iu;

const VIRTUAL_VENDOR_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/^qemu/iu, "qemu"],
  [/^amazon ec2/iu, "amazon"],
  [/^google/iu, "google"],
  [/^vmware/iu, "vmware"],
  [/^innotek|virtualbox/iu, "oracle"],
  [/^xen/iu, "xen"],
  [/^parallels/iu, "parallels"],
  [/^digitalocean/iu, "digitalocean"],
  [/^hetzner/iu, "hetzner"],
  [/^openstack/iu, "openstack"],
  [/^linode|^akamai/iu, "linode"],
  [/^vultr/iu, "vultr"],
  [/^alibaba cloud/iu, "alibaba"],
  [/^scaleway/iu, "scaleway"],
  [/^(?:kvm|standard pc \()/iu, "kvm"],
  [/^bochs/iu, "bochs"],
  [/^virtualmac|^apple virtualization/iu, "apple-virtualization"],
];

function cleanString(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.replace(/\0/gu, "").trim();
  if (trimmed.length === 0 || PLACEHOLDER_STRING.test(trimmed)) return null;
  return trimmed.slice(0, 128);
}

function virtualVendor(...values: Array<string | null>): string | null {
  for (const value of values) {
    if (value === null) continue;
    for (const [pattern, name] of VIRTUAL_VENDOR_PATTERNS) {
      if (pattern.test(value)) return name;
    }
  }
  return null;
}

function hyperVGuest(vendor: string | null, product: string | null): boolean {
  return (
    vendor !== null &&
    /^microsoft corporation/iu.test(vendor) &&
    product !== null &&
    /virtual machine/iu.test(product)
  );
}

export function parseOsRelease(text: string): HostOs {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/u.exec(line);
    if (!match) continue;
    let value = match[2]!.trim();
    if (
      value.length >= 2 &&
      (value.startsWith('"') || value.startsWith("'")) &&
      value.endsWith(value[0]!)
    ) {
      value = value.slice(1, -1).replace(/\\(.)/gu, "$1");
    }
    values.set(match[1]!, value);
  }
  const token = (value: string | undefined) => {
    const cleaned = value?.trim().toLowerCase().slice(0, 64);
    return cleaned ? cleaned : null;
  };
  return {
    family: "linux",
    id: token(values.get("ID")),
    idLike: (values.get("ID_LIKE") ?? "")
      .split(/\s+/u)
      .map((entry) => token(entry))
      .filter((entry): entry is string => entry !== null)
      .slice(0, 16),
    name:
      cleanString(values.get("NAME")) ?? cleanString(values.get("PRETTY_NAME")),
    version:
      cleanString(values.get("VERSION_ID"))?.slice(0, 64) ??
      cleanString(values.get("BUILD_ID"))?.slice(0, 64) ??
      null,
  };
}

function linuxModel(
  productName: string | null,
  productFamily: string | null,
): string | null {
  if (productFamily !== null && productName?.startsWith(productFamily)) {
    return productFamily;
  }
  return productName ?? productFamily;
}

async function linuxInternalBattery(
  io: MachineProbeIo,
): Promise<boolean | null> {
  const supplies = await io.readDir(POWER_SUPPLY_DIR);
  if (supplies === null) return null;
  for (const supply of supplies) {
    const dir = path.posix.join(POWER_SUPPLY_DIR, supply);
    const type = (await io.readFile(path.posix.join(dir, "type")))?.trim();
    if (type !== "Battery") continue;
    const scope = (await io.readFile(path.posix.join(dir, "scope")))?.trim();
    if (scope !== "Device") return true;
  }
  return false;
}

async function linuxVirtualization(
  io: MachineProbeIo,
  dmi: { vendor: string | null; product: string | null },
): Promise<string | null> {
  const detected = (await io.run("systemd-detect-virt", []))?.trim() ?? null;
  if (detected !== null && detected.length > 0) {
    return detected === "none" || detected === "wsl" ? null : detected;
  }
  if ((await io.readFile("/.dockerenv")) !== null) return "docker";
  if ((await io.readFile("/run/.containerenv")) !== null) return "podman";
  if (hyperVGuest(dmi.vendor, dmi.product)) return "microsoft";
  return virtualVendor(dmi.vendor, dmi.product);
}

export async function probeLinuxGraphicalSession(
  io: MachineProbeIo,
): Promise<boolean | null> {
  const list = await io.run("loginctl", ["list-sessions", "--no-legend"]);
  if (list === null) return null;
  const sessionIds = list
    .split(/\r?\n/u)
    .map((line) => line.trim().split(/\s+/u)[0] ?? "")
    .filter((id) => /^[A-Za-z0-9_-]+$/u.test(id));
  if (sessionIds.length === 0) return false;
  const types = await io.run("loginctl", [
    "show-session",
    ...sessionIds,
    "-p",
    "Type",
    "--value",
  ]);
  if (types === null) return null;
  return types
    .split(/\r?\n/u)
    .some((type) => GRAPHICAL_SESSION_TYPES.has(type.trim().toLowerCase()));
}

async function readLinuxFacts(
  io: MachineProbeIo,
  options: { wsl: boolean },
): Promise<Omit<HostMachineFacts, "graphicalSession">> {
  let os: HostOs | null = null;
  for (const candidate of OS_RELEASE_PATHS) {
    const text = await io.readFile(candidate);
    if (text !== null) {
      os = parseOsRelease(text);
      break;
    }
  }
  if (options.wsl) {
    return {
      os,
      model: null,
      chassisType: null,
      internalBattery: null,
      virtualization: null,
      serverEdition: null,
    };
  }
  const dmi = async (name: string) =>
    cleanString(await io.readFile(path.posix.join(DMI_DIR, name)));
  const [vendor, product, family, chassis] = await Promise.all([
    dmi("sys_vendor"),
    dmi("product_name"),
    dmi("product_family"),
    dmi("chassis_type"),
  ]);
  const chassisType = chassis === null ? null : Number.parseInt(chassis, 10);
  const [internalBattery, virtualization] = await Promise.all([
    linuxInternalBattery(io),
    linuxVirtualization(io, { vendor, product }),
  ]);
  return {
    os,
    model: linuxModel(product, family),
    chassisType:
      chassisType !== null && Number.isInteger(chassisType) && chassisType >= 0
        ? chassisType
        : null,
    internalBattery,
    virtualization,
    serverEdition: null,
  };
}

const spHardwareSchemaKeys = ["machine_name", "machine_model"] as const;

function parseSystemProfilerHardware(text: string | null): {
  name: string | null;
  identifier: string | null;
} {
  if (text === null) return { name: null, identifier: null };
  try {
    const parsed: unknown = JSON.parse(text);
    const entry =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { SPHardwareDataType?: unknown }).SPHardwareDataType
        : undefined;
    const first: unknown = Array.isArray(entry) ? entry[0] : undefined;
    if (typeof first !== "object" || first === null) {
      return { name: null, identifier: null };
    }
    const record = first as Partial<
      Record<(typeof spHardwareSchemaKeys)[number], unknown>
    >;
    return {
      name:
        typeof record.machine_name === "string"
          ? cleanString(record.machine_name)
          : null,
      identifier:
        typeof record.machine_model === "string"
          ? cleanString(record.machine_model)
          : null,
    };
  } catch {
    return { name: null, identifier: null };
  }
}

async function readMacFacts(io: MachineProbeIo): Promise<HostMachineFacts> {
  const [hardware, identifier, hypervisor, battery, version] =
    await Promise.all([
      io.run("/usr/sbin/system_profiler", [
        "SPHardwareDataType",
        "-json",
        "-detailLevel",
        "mini",
      ]),
      io.run("/usr/sbin/sysctl", ["-n", "hw.model"]),
      io.run("/usr/sbin/sysctl", ["-n", "kern.hv_vmm_present"]),
      io.run("/usr/bin/pmset", ["-g", "batt"]),
      io.run("/usr/bin/sw_vers", ["-productVersion"]),
    ]);
  const parsed = parseSystemProfilerHardware(hardware);
  const modelIdentifier = parsed.identifier ?? cleanString(identifier);
  const model = parsed.name;
  const virtualization =
    (modelIdentifier !== null && /^VirtualMac/iu.test(modelIdentifier)) ||
    (model !== null && /^Apple Virtual/iu.test(model)) ||
    hypervisor?.trim() === "1"
      ? "apple-virtualization"
      : null;
  return {
    os: {
      family: "macos",
      id: null,
      idLike: [],
      name: "macOS",
      version: cleanString(version)?.slice(0, 64) ?? null,
    },
    model,
    chassisType: null,
    internalBattery: battery === null ? null : /InternalBattery/u.test(battery),
    virtualization,
    graphicalSession: null,
    serverEdition: null,
  };
}

const WINDOWS_PROBE_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$e=Get-CimInstance Win32_SystemEnclosure",
  "$b=@(Get-CimInstance Win32_Battery)",
  "$c=Get-CimInstance Win32_ComputerSystem",
  "$o=Get-CimInstance Win32_OperatingSystem",
  "[pscustomobject]@{chassis=@($e.ChassisTypes);batteries=$b.Count;manufacturer=$c.Manufacturer;model=$c.Model;caption=$o.Caption;version=$o.Version;productType=$o.ProductType}|ConvertTo-Json -Compress",
].join(";");

export function parseWindowsProbe(text: string): HostMachineFacts | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const string = (value: unknown) =>
    typeof value === "string" ? cleanString(value) : null;
  const chassisValues = Array.isArray(record.chassis)
    ? record.chassis
    : [record.chassis];
  const chassisType = chassisValues.find(
    (value): value is number => Number.isInteger(value) && Number(value) >= 0,
  );
  const manufacturer = string(record.manufacturer);
  const model = string(record.model);
  const caption = string(record.caption)?.replace(/^Microsoft\s+/u, "") ?? null;
  const productType =
    typeof record.productType === "number" ? record.productType : null;
  return {
    os: {
      family: "windows",
      id: null,
      idLike: [],
      name: caption,
      version: string(record.version)?.slice(0, 64) ?? null,
    },
    model,
    chassisType: chassisType ?? null,
    internalBattery:
      typeof record.batteries === "number" ? record.batteries > 0 : null,
    virtualization: hyperVGuest(manufacturer, model)
      ? "microsoft"
      : virtualVendor(manufacturer, model),
    graphicalSession: null,
    serverEdition: productType === null ? null : productType !== 1,
  };
}

async function readWindowsFacts(
  io: MachineProbeIo,
): Promise<HostMachineFacts | null> {
  const output = await io.run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    WINDOWS_PROBE_SCRIPT,
  ]);
  return output === null ? null : parseWindowsProbe(output);
}

export async function readMachineFacts(
  platform: HostPlatform,
  io: MachineProbeIo,
  cachedStatic?: Promise<HostMachineFacts | null>,
): Promise<HostMachineFacts | null> {
  const base = await (cachedStatic ?? readStaticMachineFacts(platform, io));
  if (base === null || platform !== "linux") return base;
  return { ...base, graphicalSession: await probeLinuxGraphicalSession(io) };
}

export async function readStaticMachineFacts(
  platform: HostPlatform,
  io: MachineProbeIo,
): Promise<HostMachineFacts | null> {
  switch (platform) {
    case "darwin":
      return readMacFacts(io);
    case "win32":
      return readWindowsFacts(io);
    case "linux":
    case "wsl":
      return {
        ...(await readLinuxFacts(io, { wsl: platform === "wsl" })),
        graphicalSession: null,
      };
    case "unknown":
      return null;
  }
}

function createNodeMachineProbeIo(): MachineProbeIo {
  const env = sanitizeInheritedChildProcessEnv({ env: process.env });
  return {
    async readFile(filePath) {
      try {
        return await fs.readFile(filePath, "utf8");
      } catch {
        return null;
      }
    },
    async readDir(dirPath) {
      try {
        return await fs.readdir(dirPath);
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
      }
    },
    async run(command, args) {
      try {
        const { stdout } = await execHostFile(command, args, {
          env: { ...env, LC_ALL: "C" },
          timeout:
            command === "powershell.exe"
              ? WINDOWS_PROBE_TIMEOUT_MS
              : PROBE_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
        });
        return stdout;
      } catch (error) {
        const stdout = (error as { stdout?: unknown }).stdout;
        const code = (error as { code?: unknown }).code;
        return typeof code === "number" &&
          typeof stdout === "string" &&
          stdout.trim().length > 0
          ? stdout
          : null;
      }
    },
  };
}

export interface MachineFactsReader {
  read(): Promise<HostMachineFacts | null>;
}

export function createMachineFactsReader(options: {
  platform: HostPlatform;
  logger: HostDaemonLogger;
  io?: MachineProbeIo;
  waitMs?: number;
}): MachineFactsReader {
  const io = options.io ?? createNodeMachineProbeIo();
  const waitMs = options.waitMs ?? SESSION_OPEN_WAIT_MS;
  const logFailure = (error: unknown) => {
    options.logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      "Could not read machine facts",
    );
    return null;
  };
  const cachedStatic = readStaticMachineFacts(options.platform, io).catch(
    logFailure,
  );
  return {
    async read() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs);
        timer.unref?.();
      });
      try {
        return await Promise.race([
          readMachineFacts(options.platform, io, cachedStatic).catch(
            logFailure,
          ),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
