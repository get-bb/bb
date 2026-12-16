import {
  createContext,
  useContext,
  type ReactNode,
  type ComponentType,
} from "react";
import type { Contribution } from "@bb/plugin-runtime";
import type { FrameProps } from "@get-bb/plugin/composer-view";
import type { PluginComposerSlot } from "./plugin-slots";

type Layout = Omit<FrameProps, "part"> & { editor: ReactNode };
export const ComposerFrameContext = createContext<Layout | null>(null);
const frames = new WeakSet<PluginComposerSlot["component"]>();
export function isFrame(component: PluginComposerSlot["component"]) {
  return frames.has(component);
}

export function availableComposers(
  slots: readonly PluginComposerSlot[],
  core: ReadonlySet<string>,
) {
  if (!slots.some((slot) => isFrame(slot.component))) return slots;
  const usable = slots.some(
    (slot) => core.has(slot.pluginId) && !isFrame(slot.component),
  );
  return slots.filter(
    (slot) => !isFrame(slot.component) || (usable && !core.has(slot.pluginId)),
  );
}

export function composerFrame(item: Contribution, active: () => boolean) {
  const View = item.component as ComponentType<FrameProps>;
  function Frame() {
    const layout = useContext(ComposerFrameContext);
    if (!layout) throw Error("Composer frame requires a host editor");
    const { editor, surface, locked, enter } = layout;
    if (!active()) return <>{editor}</>;
    return (
      <>
        <View part="above" surface={surface} locked={locked} enter={enter} />
        {editor}
        <View part="below" surface={surface} locked={locked} enter={enter} />
      </>
    );
  }
  frames.add(Frame);
  return Frame;
}
