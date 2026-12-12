import { createContext, useContext } from "react";
import type { CreateAppOutlet } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { usePluginId } from "./plugin-context";
import { PluginSlotMount } from "./PluginSlotMount";

const Ancestors = createContext<readonly symbol[]>([]);

export const createAppOutlet: CreateAppOutlet = ({ id, mode, token }) => {
  return function AppOutlet({ input, exclude, children }) {
    const pluginId = usePluginId();
    const slots = usePluginSlotKind("appSlots");
    const ancestors = useContext(Ancestors);
    const owner = slots.find(
      (slot) =>
        slot.kind === "outlet" &&
        slot.token === token &&
        slot.pluginId === pluginId,
    );
    if (!owner || ancestors.includes(token)) return null;
    const target = pluginId + ":" + id;
    const contributions = slots
      .filter((slot) => slot.kind === "contribution")
      .filter(
        (slot) => slot.target === target && !exclude?.includes(slot.pluginId),
      )
      .sort((a, b) => a.order - b.order);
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
              crashResetKey={owner.generation + ":" + generation}
              crashFallback={null}
            >
              <Component {...input} />
            </PluginSlotMount>
          ),
        )}
      </Ancestors.Provider>
    );
  };
};
