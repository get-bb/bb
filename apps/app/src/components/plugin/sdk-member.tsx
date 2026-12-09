import { lazy, useContext, useState, type ComponentType } from "react";
import { defineSplit } from "@/lib/define-split";
import { PluginSlotRevealingContext } from "./plugin-context";

function NotYetLoaded() {
  return null;
}

export function sdkMember<P extends object>({
  id,
  load,
  mountWhen,
}: {
  id: string;
  load: () => Promise<ComponentType<P>>;
  mountWhen?: (props: P) => boolean;
}) {
  const Split = defineSplit<P>({
    id,
    tier: "preload",
    load,
    loading: NotYetLoaded,
    ...(mountWhen === undefined ? {} : { mountWhen }),
  });
  const HoldSlotUntilLoaded = lazy(async () => {
    await Split.preload();
    return { default: Split };
  });
  function SdkMember(props: P) {
    const slotRevealing = useContext(PluginSlotRevealingContext);
    const [View] = useState<ComponentType<P>>(() =>
      slotRevealing?.() === true &&
      !Split.isLoaded() &&
      (mountWhen?.(props) ?? true)
        ? HoldSlotUntilLoaded
        : Split,
    );
    return <View {...props} />;
  }
  SdkMember.displayName = `SdkMember(${id})`;
  return Object.assign(SdkMember, { preload: Split.preload });
}
