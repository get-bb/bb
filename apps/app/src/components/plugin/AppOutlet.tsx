import {
  createContext,
  createElement,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import { useAtomValue } from "jotai";
import type { CreateAppOutlet } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { pluginPartPickAtom } from "@/lib/plugin-choice-picks";
import {
  REPLACEMENT_RULE,
  useExclusiveResolution,
} from "@/lib/plugin-replacement-preference";
import { usePluginSlotKind, type PluginSlotSnapshot } from "@/lib/plugin-slots";
import { pluginRootProps } from "@/lib/portal-scope";
import {
  PluginContext,
  PluginSlotOwnershipContext,
  PluginSlotRevealingContext,
  usePluginId,
} from "./plugin-context";
import { PluginReplacementSlot } from "./PluginReplacementSlot";
import { PluginSlotMount } from "./PluginSlotMount";

const Ancestors = createContext<readonly symbol[]>([]);

type AppSlot = PluginSlotSnapshot["appSlots"][number];
type AppSlotContribution = Extract<AppSlot, { kind: "contribution" }>;

function entryKey({ pluginId, id }: AppSlotContribution): string {
  return pluginId + ":" + id;
}

function contributionsTo(
  slots: readonly AppSlot[],
  target: string,
): AppSlotContribution[] {
  return slots
    .filter((slot) => slot.kind === "contribution")
    .filter((slot) => slot.target === target)
    .sort((a, b) => a.order - b.order);
}

function useSlotEntries(id: string, owner: string | undefined) {
  const pluginId = usePluginId();
  const target = (owner ?? pluginId) + ":" + id;
  const slots = usePluginSlotKind("appSlots");
  return useMemo(
    () =>
      contributionsTo(slots, target).map((slot) => ({
        key: entryKey(slot),
        id: slot.id,
        pluginId: slot.pluginId,
        data: slot.data,
      })),
    [slots, target],
  );
}

function createReplaceableOutlet(
  id: string,
  token: symbol,
  owner: string | undefined,
): (props: Parameters<ReturnType<CreateAppOutlet>>[0]) => ReactNode {
  return function ReplaceableOutlet({ input, children }) {
    const pluginId = usePluginId();
    const ownership = useContext(PluginSlotOwnershipContext);
    const revealing = useContext(PluginSlotRevealingContext);
    const slots = usePluginSlotKind("appSlots");
    const ancestors = useContext(Ancestors);
    const target = (owner ?? pluginId) + ":" + id;
    const pick = useAtomValue(pluginPartPickAtom(target));
    const replacement = useExclusiveResolution(
      slots
        .filter((slot) => slot.kind === "contribution")
        .filter((slot) => slot.target === target),
      pick,
      REPLACEMENT_RULE,
    );
    const isOwned = slots.some(
      (slot) =>
        slot.kind === "outlet" &&
        slot.token === token &&
        slot.pluginId === pluginId,
    );
    if (!isOwned) return null;
    const original = children ?? null;
    if (ancestors.includes(token) || replacement.kind === "builtin")
      return original;
    return (
      <Ancestors.Provider value={[...ancestors, token]}>
        <PluginReplacementSlot
          replacement={replacement}
          slotKind={"app:" + target}
          original={
            <PluginContext.Provider value={pluginId}>
              <PluginSlotOwnershipContext.Provider value={ownership}>
                <PluginSlotRevealingContext.Provider value={revealing}>
                  <div {...pluginRootProps(pluginId)} className="contents">
                    {original}
                  </div>
                </PluginSlotRevealingContext.Provider>
              </PluginSlotOwnershipContext.Provider>
            </PluginContext.Provider>
          }
        >
          {({ component }, Original) => {
            const props = { ...input, Original };
            return createElement(component, props);
          }}
        </PluginReplacementSlot>
      </Ancestors.Provider>
    );
  };
}

function createListOutlet(
  id: string,
  token: symbol,
  mode: "single" | "list",
  owner: string | undefined,
): (props: Parameters<ReturnType<CreateAppOutlet>>[0]) => ReactNode {
  return function AppOutlet({ input, exclude, only, children }) {
    const pluginId = usePluginId();
    const slots = usePluginSlotKind("appSlots");
    const ancestors = useContext(Ancestors);
    const outlet = slots.find(
      (slot) =>
        slot.kind === "outlet" &&
        slot.token === token &&
        slot.pluginId === pluginId,
    );
    if (!outlet || ancestors.includes(token)) return null;
    const target = (owner ?? pluginId) + ":" + id;
    const contributions = contributionsTo(slots, target).filter(
      (slot) =>
        !exclude?.includes(slot.pluginId) &&
        (only === undefined || entryKey(slot) === only),
    );
    if (!contributions.length) return children ?? null;
    const active =
      mode === "single" ? contributions.slice(0, 1) : contributions;
    return (
      <Ancestors.Provider value={[...ancestors, token]}>
        {active.map(
          ({
            component: Component,
            pluginId: contributor,
            id: slotId,
            generation,
          }) => (
            <PluginSlotMount
              key={contributor + ":" + slotId + ":" + generation}
              pluginId={contributor}
              slotKind={"app:" + target}
              slotId={slotId}
              crashResetKey={outlet.generation + ":" + generation}
              crashFallback={null}
            >
              <Component {...input} />
            </PluginSlotMount>
          ),
        )}
      </Ancestors.Provider>
    );
  };
}

export const createAppOutlet: CreateAppOutlet = ({
  id,
  mode,
  owner,
  replaceable,
  token,
}) =>
  Object.assign(
    replaceable
      ? createReplaceableOutlet(id, token, owner)
      : createListOutlet(id, token, mode, owner),
    { useEntries: () => useSlotEntries(id, owner) },
  );
