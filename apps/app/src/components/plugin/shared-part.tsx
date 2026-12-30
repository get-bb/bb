import {
  isValidElement,
  useId,
  type ComponentType,
  type ReactNode,
} from "react";
import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { runAsPlugin, useCurrentPluginId } from "./plugin-context";
import { PluginSlotMount } from "./PluginSlotMount";

function holdsElement(value: unknown): value is ReactNode {
  return (
    isValidElement(value) || (Array.isArray(value) && value.some(holdsElement))
  );
}

function shareComponent(
  pluginId: string,
  part: string,
  Shared: ComponentType<object>,
): ComponentType<object> {
  return function SharedPart(props) {
    const caller = useCurrentPluginId();
    const instanceId = useId();
    const passed =
      caller === null || caller === pluginId
        ? props
        : Object.fromEntries(
            Object.entries(props).map(([name, value]: [string, unknown]) => [
              name,
              holdsElement(value) ? (
                <PluginSlotMount
                  pluginId={caller}
                  slotKind={`passed:${part}`}
                  slotId={name}
                  instanceId={instanceId}
                >
                  {value}
                </PluginSlotMount>
              ) : (
                value
              ),
            ]),
          );
    return (
      <PluginSlotMount
        pluginId={pluginId}
        slotKind="component"
        slotId={part}
        instanceId={instanceId}
      >
        <Shared {...passed} />
      </PluginSlotMount>
    );
  };
}

export function sharePart(
  pluginId: string,
  service: GraphService,
  name: string,
  value: unknown,
): unknown {
  if (service.members[name]?.kind === "component")
    return shareComponent(
      pluginId,
      `${service.id}.${name}`,
      value as ComponentType<object>,
    );
  const hook = value as (...args: readonly unknown[]) => unknown;
  return (...args: readonly unknown[]) =>
    runAsPlugin(pluginId, () => hook(...args));
}
