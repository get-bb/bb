import { useId, useSyncExternalStore, type CSSProperties } from "react";
import type { IconSvgElement } from "@hugeicons/react";
import CloudIcon from "@hugeicons/core-free-icons/CloudIcon";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import LaptopIcon from "@hugeicons/core-free-icons/LaptopIcon";
import ServerStack01Icon from "@hugeicons/core-free-icons/ServerStack01Icon";
import type { MachineKind } from "@bb/domain";
import {
  resolveMachineOsMark,
  type MachineIconInput,
  type MachineOsMark,
} from "@bb/domain/machine-icon";
import { cn } from "../../lib/utils";
import { MACHINE_OS_MARK_GLYPHS } from "./machine-os-marks";

const KIND_GLYPHS: Readonly<Record<MachineKind | "unknown", IconSvgElement>> = {
  laptop: LaptopIcon,
  desktop: ComputerIcon,
  server: ServerStack01Icon,
  cloud: CloudIcon,
  unknown: ComputerIcon,
};

const GLYPH_TRANSFORM = "translate(-1.2 -1.2) scale(0.82)";
const MARK_CENTER = 17;
const MARK_CUTOUT_RADIUS = 8.4;
const MARK_WIDTH = 13;
const VIEWBOX_SIZE = 24;

export const MACHINE_KIND_LABELS: Readonly<Record<MachineKind, string>> = {
  laptop: "Laptop",
  desktop: "Desktop",
  server: "Server",
  cloud: "Cloud",
};

export function machineOsMarkTitle(mark: MachineOsMark): string {
  return MACHINE_OS_MARK_GLYPHS[mark].title;
}

export function machineOsMarkColor(mark: MachineOsMark): string {
  const glyph = MACHINE_OS_MARK_GLYPHS[mark];
  return `light-dark(${glyph.light}, ${glyph.dark})`;
}

type MarkPaths = Readonly<Record<MachineOsMark, string>>;

let markPaths: MarkPaths | null = null;
let markPathsLoad: Promise<void> | null = null;
const markPathListeners = new Set<() => void>();

export function loadMachineOsMarkPaths(): Promise<void> {
  markPathsLoad ??= import("./machine-os-mark-paths").then(
    (module) => {
      markPaths = module.MACHINE_OS_MARK_PATHS;
      for (const listener of markPathListeners) listener();
    },
    (error: unknown) => {
      markPathsLoad = null;
      throw error;
    },
  );
  return markPathsLoad;
}

function subscribeToMarkPaths(listener: () => void): () => void {
  markPathListeners.add(listener);
  loadMachineOsMarkPaths().catch(() => undefined);
  return () => {
    markPathListeners.delete(listener);
  };
}

function readMarkPaths(): MarkPaths | null {
  return markPaths;
}

function useMarkPaths(): MarkPaths | null {
  return useSyncExternalStore(
    subscribeToMarkPaths,
    readMarkPaths,
    readMarkPaths,
  );
}

function Glyph({ icon }: { icon: IconSvgElement }) {
  return icon.map(([tag, { key, ...attributes }], index) => {
    const Element = tag;
    return <Element key={String(key ?? index)} {...attributes} />;
  });
}

export interface MachineKindIconProps {
  kind: MachineKind | null;
  mark: MachineOsMark | null;
  className?: string;
  style?: CSSProperties;
  "aria-hidden"?: boolean | "true" | "false";
  "aria-label"?: string;
}

export function MachineKindIcon({
  kind,
  mark,
  className,
  style,
  "aria-hidden": ariaHidden,
  "aria-label": ariaLabel,
}: MachineKindIconProps) {
  const maskId = `bb-machine-icon-${useId().replace(/[^A-Za-z0-9_-]/gu, "")}`;
  const glyph = KIND_GLYPHS[kind ?? "unknown"];
  const paths = useMarkPaths();
  const osMark =
    mark === null ? null : { mark, glyph: MACHINE_OS_MARK_GLYPHS[mark] };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      className={cn(className)}
      style={style}
      aria-hidden={ariaHidden}
      aria-label={ariaLabel}
      role={ariaLabel ? "img" : undefined}
      data-icon={`machine:${kind ?? "unknown"}${mark === null ? "" : `:${mark}`}`}
      data-icon-root=""
      data-machine-kind={kind ?? "unknown"}
      data-machine-os={mark ?? undefined}
    >
      {osMark === null ? (
        <Glyph icon={glyph} />
      ) : (
        <>
          <defs>
            <mask
              id={maskId}
              maskUnits="userSpaceOnUse"
              x="-2"
              y="-2"
              width="28"
              height="28"
            >
              <rect x="-2" y="-2" width="28" height="28" fill="white" />
              <circle
                cx={MARK_CENTER}
                cy={MARK_CENTER}
                r={MARK_CUTOUT_RADIUS}
                fill="black"
              />
            </mask>
          </defs>
          <g mask={`url(#${maskId})`}>
            <g transform={GLYPH_TRANSFORM}>
              <Glyph icon={glyph} />
            </g>
          </g>
          {paths === null ? null : (
            <path
              d={paths[osMark.mark]}
              transform={`translate(${MARK_CENTER} ${MARK_CENTER}) scale(${(MARK_WIDTH * osMark.glyph.scale) / VIEWBOX_SIZE}) translate(-12 -12)`}
              style={{ fill: machineOsMarkColor(osMark.mark) }}
              data-machine-os-mark=""
            />
          )}
        </>
      )}
    </svg>
  );
}

export interface MachineIconProps extends Omit<
  MachineKindIconProps,
  "kind" | "mark"
> {
  machine: MachineIconInput;
}

export function MachineIcon({ machine, ...props }: MachineIconProps) {
  return (
    <MachineKindIcon
      kind={machine.kind}
      mark={resolveMachineOsMark(machine.os)}
      {...props}
    />
  );
}
