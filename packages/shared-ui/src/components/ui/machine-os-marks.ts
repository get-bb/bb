import type { MachineOsMark } from "@bb/domain";

export interface MachineOsMarkGlyph {
  title: string;
  scale: number;
  brand: string;
  light: string;
  dark: string;
}

export const MACHINE_OS_MARK_GLYPHS: Readonly<
  Record<MachineOsMark, MachineOsMarkGlyph>
> = {
  apple: {
    title: "macOS",
    scale: 1,
    brand: "#A2AAAD",
    light: "#8E9699",
    dark: "#A2AAAD",
  },
  windows: {
    title: "Windows",
    scale: 0.85,
    brand: "#2F8FE8",
    light: "#2F8FE8",
    dark: "#2F8FE8",
  },
  linux: {
    title: "Linux",
    scale: 1,
    brand: "#FCC624",
    light: "#BF8B00",
    dark: "#FCC624",
  },
  ubuntu: {
    title: "Ubuntu",
    scale: 1,
    brand: "#E95420",
    light: "#E95420",
    dark: "#E95420",
  },
  debian: {
    title: "Debian",
    scale: 1,
    brand: "#D70A53",
    light: "#D70A53",
    dark: "#D70A53",
  },
  fedora: {
    title: "Fedora",
    scale: 1,
    brand: "#51A2DA",
    light: "#4A9CD3",
    dark: "#51A2DA",
  },
  archlinux: {
    title: "Arch Linux",
    scale: 1,
    brand: "#1793D1",
    light: "#1793D1",
    dark: "#1793D1",
  },
  omarchy: {
    title: "Omarchy",
    scale: 1,
    brand: "#9ECE6A",
    light: "#74A13D",
    dark: "#9ECE6A",
  },
  linuxmint: {
    title: "Linux Mint",
    scale: 1,
    brand: "#86BE43",
    light: "#6EA423",
    dark: "#86BE43",
  },
  nixos: {
    title: "NixOS",
    scale: 1,
    brand: "#5277C3",
    light: "#5277C3",
    dark: "#5277C3",
  },
  popos: {
    title: "Pop!_OS",
    scale: 1,
    brand: "#48B9C7",
    light: "#2BA3B1",
    dark: "#48B9C7",
  },
  opensuse: {
    title: "openSUSE",
    scale: 1,
    brand: "#73BA25",
    light: "#5FA500",
    dark: "#73BA25",
  },
  manjaro: {
    title: "Manjaro",
    scale: 1,
    brand: "#35BFA4",
    light: "#00A78D",
    dark: "#35BFA4",
  },
  endeavouros: {
    title: "EndeavourOS",
    scale: 1,
    brand: "#7F7FFF",
    light: "#7F7FFF",
    dark: "#7F7FFF",
  },
  alpinelinux: {
    title: "Alpine Linux",
    scale: 1,
    brand: "#0D597F",
    light: "#0D597F",
    dark: "#236990",
  },
  redhat: {
    title: "Red Hat",
    scale: 1,
    brand: "#EE0000",
    light: "#EE0000",
    dark: "#EE0000",
  },
  rockylinux: {
    title: "Rocky Linux",
    scale: 1,
    brand: "#10B981",
    light: "#00A972",
    dark: "#10B981",
  },
  almalinux: {
    title: "AlmaLinux",
    scale: 1,
    brand: "#FFCB1F",
    light: "#BF8C00",
    dark: "#FFCB1F",
  },
  centos: {
    title: "CentOS",
    scale: 1,
    brand: "#262577",
    light: "#262577",
    dark: "#535BB2",
  },
  raspberrypi: {
    title: "Raspberry Pi",
    scale: 1,
    brand: "#A22846",
    light: "#A22846",
    dark: "#B03651",
  },
  kalilinux: {
    title: "Kali Linux",
    scale: 1,
    brand: "#557C94",
    light: "#557C94",
    dark: "#557C94",
  },
  gentoo: {
    title: "Gentoo",
    scale: 1,
    brand: "#54487A",
    light: "#54487A",
    dark: "#675C8F",
  },
  zorin: {
    title: "Zorin",
    scale: 1,
    brand: "#15A6F0",
    light: "#009CE6",
    dark: "#15A6F0",
  },
  elementary: {
    title: "elementary",
    scale: 1,
    brand: "#64BAFF",
    light: "#439ADD",
    dark: "#64BAFF",
  },
};
