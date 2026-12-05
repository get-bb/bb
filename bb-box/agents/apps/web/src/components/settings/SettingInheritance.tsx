import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
} from "@bb-box/agents-protocol";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Popover } from "@astryxdesign/core/Popover";
import { CheckIcon, LayersIcon } from "~/lib/icons";
import * as Equal from "effect/Equal";

import { cn } from "../../lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";

interface InheritanceLayer {
  readonly key: "environment" | "built-in";
  readonly label: string;
  readonly value: string;
  readonly effective: boolean;
  readonly set: boolean;
}

function formatValue(key: keyof AppSettings, value: unknown): string {
  if (value === null || value === undefined) {
    return key === "newThreadModel" ? "Automatic" : "Not set";
  }
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value === "" ? "Empty" : value;
  if (Array.isArray(value))
    return `${value.length} ${value.length === 1 ? "item" : "items"}`;
  if (
    typeof value === "object" &&
    "model" in value &&
    typeof value.model === "string"
  ) {
    return value.model;
  }
  return "Custom";
}

/**
 * Same order as `resolveProjectSettings`.
 */
export function settingInheritanceLayers(
  environmentLabel: string,
  environmentSettings: AppSettings,
  key: keyof AppSettings,
): readonly InheritanceLayer[] {
  const environmentValue = environmentSettings[key];
  const environmentSet = !Equal.equals(
    environmentValue,
    DEFAULT_APP_SETTINGS[key],
  );
  const builtIn = DEFAULT_APP_SETTINGS[key];
  return [
    {
      key: "environment",
      label: environmentLabel,
      value: environmentSet ? formatValue(key, environmentValue) : "Inherits",
      effective: environmentSet,
      set: environmentSet,
    },
    {
      key: "built-in",
      label: "Default",
      value: formatValue(key, builtIn),
      effective: !environmentSet,
      set: true,
    },
  ];
}

export type SettingInheritanceState =
  | "default"
  | "environment"
  | "inherited"
  | "overridden"
  | "mixed";

export function SettingInheritance({
  state,
  summary,
  environmentLabel,
  settings,
  keys,
}: {
  state: SettingInheritanceState;
  summary: string;
  environmentLabel: string;
  settings: AppSettings;
  keys: readonly (keyof AppSettings)[];
}) {
  const key = keys[0];
  if (!key) return null;
  const overrideSummary = summary;
  const layers = settingInheritanceLayers(environmentLabel, settings, key);
  // Agents' one server is in the cloud.
  const machine = "cloud";
  return (
    <Popover
      label={`Where ${environmentLabel}'s value comes from`}
      placement="below"
      alignment="start"
      width={280}
      padding={0}
      content={
        <div className="divide-y divide-(--color-border)">
          <section className="px-3 py-2.5">
            <h4 className="flex items-center gap-1.5 pb-1.5 text-xs font-medium text-muted-foreground">
              <EnvironmentMachineIcon
                aria-hidden
                kind={machine}
                className="size-3.5 shrink-0"
              />
              <span className="min-w-0 truncate">{environmentLabel}</span>
            </h4>
            <ol role="list" className="text-(length:--text-body-size)">
              {layers.map((layer) => (
                <li
                  key={layer.key}
                  className={cn(
                    "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-2 py-1",
                    layer.effective && "bg-(--color-background-muted)",
                  )}
                >
                  <span
                    className={cn(
                      "min-w-0 truncate",
                      layer.effective
                        ? "font-medium text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {layer.key === "environment" ? "Environment" : layer.label}
                  </span>
                  <span
                    className={cn(
                      "flex items-center gap-1.5 tabular-nums",
                      layer.effective
                        ? "text-foreground"
                        : layer.set
                          ? "text-muted-foreground"
                          : "text-muted-foreground",
                    )}
                  >
                    <span className="max-w-32 truncate">{layer.value}</span>
                    {layer.effective ? (
                      <CheckIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-foreground"
                      />
                    ) : (
                      <span aria-hidden className="size-3.5 shrink-0" />
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      }
    >
      <IconButton
        size="sm"
        variant="ghost"
        label={`${overrideSummary}. Show where this value comes from`}
        tooltip={overrideSummary}
        icon={
          <LayersIcon
            className={cn(
              "size-3.5",
              state === "overridden" && "text-(--color-text-accent)",
              state === "mixed" && "text-warning",
            )}
          />
        }
      />
    </Popover>
  );
}
