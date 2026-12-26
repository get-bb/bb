import {
  createContext,
  useContext,
  type ComponentType,
  type ReactNode,
} from "react";
import type { ExclusiveResolution } from "@/lib/plugin-replacement-preference";
import type { ResolvedReplacement } from "@/lib/plugin-slot-resolvers";
import { PluginSlotMount, type PluginSlotCrash } from "./PluginSlotMount";

interface PluginReplacementRegistration {
  id: string;
  pluginId: string;
  generation: number;
}

const PluginOwnerRendererContext = createContext<ReactNode>(null);

function PluginOwnerRenderer() {
  return useContext(PluginOwnerRendererContext);
}

export function PluginReplacementSlot<
  Registration extends PluginReplacementRegistration,
>({
  children,
  onCrash,
  original,
  replacement,
  slotKind,
}: {
  children: (registration: Registration, Original: ComponentType) => ReactNode;
  onCrash?: (pluginId: string, crash: PluginSlotCrash) => void;
  original: ReactNode;
  replacement:
    | ResolvedReplacement<Registration>
    | ExclusiveResolution<Registration>;
  slotKind: string;
}) {
  if (replacement.kind === "loading") return null;
  if (replacement.kind !== "plugin") return original;

  const registration = replacement.registration;
  return (
    <PluginOwnerRendererContext.Provider value={original}>
      <PluginSlotMount
        key={`${registration.pluginId}/${registration.id}/${registration.generation}`}
        pluginId={registration.pluginId}
        slotKind={slotKind}
        slotId={registration.id}
        crashFallback={<PluginOwnerRenderer />}
        {...(onCrash === undefined ? {} : { onCrash })}
      >
        {children(registration, PluginOwnerRenderer)}
      </PluginSlotMount>
    </PluginOwnerRendererContext.Provider>
  );
}
