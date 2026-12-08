import type { ReactNode } from "react";
import { MACHINE_OS_MARKS, type MachineOsMark } from "@bb/domain/machine-icon";
import type { MachineKind } from "@bb/domain";
import {
  MACHINE_KIND_LABELS,
  MachineKindIcon,
  machineOsMarkTitle,
} from "@bb/shared-ui/machine-icon";
import { cn } from "@bb/shared-ui/lib/utils";

export default {
  title: "machines/Machine icon",
};

const KINDS: readonly (MachineKind | null)[] = [
  "laptop",
  "desktop",
  "server",
  "cloud",
  null,
];
const SIZES = [16, 20, 24, 32] as const;
const SIZE_CLASSES: Readonly<Record<(typeof SIZES)[number], string>> = {
  16: "size-4",
  20: "size-5",
  24: "size-6",
  32: "size-8",
};

function kindLabel(kind: MachineKind | null): string {
  return kind === null ? "Unknown" : MACHINE_KIND_LABELS[kind];
}

function markLabel(mark: MachineOsMark | null): string {
  return mark === null ? "No OS" : machineOsMarkTitle(mark);
}

function ThemePanels({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-2 gap-4">
      {(["light", "dark"] as const).map((theme) => (
        <section
          key={theme}
          data-theme-panel={theme}
          className={cn(
            theme,
            "min-w-0 overflow-x-auto rounded-lg border border-border bg-background p-4 text-foreground",
          )}
        >
          <h3 className="mb-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {theme} theme
          </h3>
          {children}
        </section>
      ))}
    </div>
  );
}

export function KindByOsMatrix() {
  const marks: readonly (MachineOsMark | null)[] = [null, ...MACHINE_OS_MARKS];
  return (
    <ThemePanels>
      <table className="border-separate border-spacing-x-3 border-spacing-y-1 text-xs">
        <thead>
          <tr>
            <th />
            {KINDS.map((kind) => (
              <th
                key={kind ?? "unknown"}
                className="font-normal text-muted-foreground"
              >
                {kindLabel(kind)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {marks.map((mark) => (
            <tr key={mark ?? "none"}>
              <th className="pr-2 text-left font-normal whitespace-nowrap text-muted-foreground">
                {markLabel(mark)}
              </th>
              {KINDS.map((kind) => (
                <td
                  key={kind ?? "unknown"}
                  className="text-center text-muted-foreground"
                >
                  <MachineKindIcon
                    kind={kind}
                    mark={mark}
                    className="inline-block size-6"
                    aria-label={`${kindLabel(kind)}, ${markLabel(mark)}`}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </ThemePanels>
  );
}

export function OsMarksBySize() {
  return (
    <ThemePanels>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-4 gap-y-3 text-xs">
        {MACHINE_OS_MARKS.map((mark) => (
          <div key={mark} className="flex min-w-0 items-center gap-2">
            {SIZES.map((size) => (
              <MachineKindIcon
                key={size}
                kind="desktop"
                mark={mark}
                className={cn(SIZE_CLASSES[size], "text-muted-foreground")}
                aria-label={`${markLabel(mark)} at ${size}px`}
              />
            ))}
            <span className="min-w-0 truncate text-muted-foreground">
              {markLabel(mark)}
            </span>
          </div>
        ))}
      </div>
    </ThemePanels>
  );
}

export function KindsBySize() {
  return (
    <ThemePanels>
      <div className="flex flex-col gap-3 text-xs">
        {KINDS.map((kind) => (
          <div key={kind ?? "unknown"} className="flex items-center gap-3">
            <span className="w-16 text-muted-foreground">
              {kindLabel(kind)}
            </span>
            {SIZES.map((size) => (
              <MachineKindIcon
                key={`${size}-apple`}
                kind={kind}
                mark="apple"
                className={cn(SIZE_CLASSES[size], "text-foreground")}
              />
            ))}
            {SIZES.map((size) => (
              <MachineKindIcon
                key={`${size}-none`}
                kind={kind}
                mark={null}
                className={cn(SIZE_CLASSES[size], "text-foreground")}
              />
            ))}
          </div>
        ))}
      </div>
    </ThemePanels>
  );
}
