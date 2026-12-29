import type { HostOsFamily, MachineKind } from "./machine-kind.js";
import type { Host } from "./host.js";

const MACHINE_KINDS: ReadonlySet<string> = new Set<MachineKind>([
  "laptop",
  "desktop",
  "server",
  "cloud",
]);

function isMachineKind(value: string): value is MachineKind {
  return MACHINE_KINDS.has(value);
}

export const MACHINE_OS_MARKS = [
  "apple",
  "windows",
  "linux",
  "ubuntu",
  "debian",
  "fedora",
  "archlinux",
  "omarchy",
  "linuxmint",
  "nixos",
  "popos",
  "opensuse",
  "manjaro",
  "endeavouros",
  "alpinelinux",
  "redhat",
  "rockylinux",
  "almalinux",
  "centos",
  "raspberrypi",
  "kalilinux",
  "gentoo",
  "zorin",
  "elementary",
] as const;
export type MachineOsMark = (typeof MACHINE_OS_MARKS)[number];

const MACHINE_OS_MARK_SET: ReadonlySet<string> = new Set(MACHINE_OS_MARKS);

export function isMachineOsMark(value: string): value is MachineOsMark {
  return MACHINE_OS_MARK_SET.has(value);
}

const LINUX_ID_MARKS: Readonly<Record<string, MachineOsMark>> = {
  ubuntu: "ubuntu",
  debian: "debian",
  fedora: "fedora",
  arch: "archlinux",
  archarm: "archlinux",
  omarchy: "omarchy",
  linuxmint: "linuxmint",
  nixos: "nixos",
  pop: "popos",
  opensuse: "opensuse",
  manjaro: "manjaro",
  "manjaro-arm": "manjaro",
  endeavouros: "endeavouros",
  alpine: "alpinelinux",
  rhel: "redhat",
  rocky: "rockylinux",
  almalinux: "almalinux",
  centos: "centos",
  raspbian: "raspberrypi",
  kali: "kalilinux",
  gentoo: "gentoo",
  zorin: "zorin",
  elementary: "elementary",
};

export interface MachineIconOs {
  family: HostOsFamily;
  id: string | null;
  idLike: readonly string[];
}

export interface MachineIconInput {
  kind: MachineKind | null;
  os: MachineIconOs | null;
}

function linuxIdMark(id: string): MachineOsMark | null {
  if (id.startsWith("opensuse")) return "opensuse";
  return Object.hasOwn(LINUX_ID_MARKS, id) ? LINUX_ID_MARKS[id]! : null;
}

export function resolveMachineOsMark(
  os: MachineIconOs | null,
): MachineOsMark | null {
  if (os === null) return null;
  switch (os.family) {
    case "macos":
      return "apple";
    case "windows":
      return "windows";
    case "linux":
      for (const id of [os.id, ...os.idLike]) {
        if (id === null) continue;
        const mark = linuxIdMark(id.toLowerCase());
        if (mark !== null) return mark;
      }
      return "linux";
    case "other":
      return null;
  }
}

const MACHINE_ICON_PREFIX = "machine:";
const UNKNOWN_KIND = "unknown";

export function machineIconName(machine: MachineIconInput): string {
  const mark = resolveMachineOsMark(machine.os);
  return `${MACHINE_ICON_PREFIX}${machine.kind ?? UNKNOWN_KIND}${mark === null ? "" : `:${mark}`}`;
}

export interface ParsedMachineIconName {
  kind: MachineKind | null;
  mark: MachineOsMark | null;
}

export function parseMachineIconName(
  name: string,
): ParsedMachineIconName | null {
  if (!name.startsWith(MACHINE_ICON_PREFIX)) return null;
  const [kindPart, markPart, ...rest] = name
    .slice(MACHINE_ICON_PREFIX.length)
    .split(":");
  if (rest.length > 0 || kindPart === undefined) return null;
  if (kindPart !== UNKNOWN_KIND && !isMachineKind(kindPart)) return null;
  const kind = isMachineKind(kindPart) ? kindPart : null;
  let mark: MachineOsMark | null = null;
  if (markPart !== undefined) {
    if (!isMachineOsMark(markPart)) return null;
    mark = markPart;
  }
  return { kind, mark };
}

export interface MachineProviderPresentation {
  id: string;
  displayName: string;
  icon: string;
  logoUrl: string | null;
}

export function machineProviderOf(
  host: Pick<Host, "machineProviderId" | "type">,
  known: MachineProviderPresentation | null | undefined,
): MachineProviderPresentation | null {
  if (host.type !== "ephemeral" || host.machineProviderId === null) return null;
  if (known?.id === host.machineProviderId) return known;
  return {
    id: host.machineProviderId,
    displayName: host.machineProviderId,
    icon: "ComputerCloud",
    logoUrl: null,
  };
}
