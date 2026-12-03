import type {
  PluginThreadActionsInlineItem,
  PluginThreadActionsTriggerProps,
} from "@get-bb/plugin-sdk";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import type { ReactNode } from "react";
import {
  NATIVE_CHROME_PLACEHOLDER_PROPS,
  useNativeChromeSlot,
} from "@/lib/native-chrome";
import { useThreadActionMenuModel } from "./ThreadActionMenuItems";
import { ThreadActionsMenu } from "./ThreadActionsMenu";
import { toNativeChromeMenu } from "./thread-action-menu-model";

const MENU_LABEL = "Thread actions";

interface NativeGlassThreadMenuProps {
  thread: { id: string };
  inline?: readonly PluginThreadActionsInlineItem[];
  requestRename?: (threadId: string) => void;
  onCloseAutoFocus?: (event: Event) => void;
  trigger(props: PluginThreadActionsTriggerProps): ReactNode;
}

function GlassMenuTrigger({
  props,
  attach,
  render,
}: {
  props: PluginThreadActionsTriggerProps;
  attach: (element: HTMLButtonElement | null) => void;
  render: (props: PluginThreadActionsTriggerProps) => ReactNode;
}) {
  const { ref, ...rest } = props;
  const composed = useComposedRefs(ref, attach);
  return render({ ...rest, ...NATIVE_CHROME_PLACEHOLDER_PROPS, ref: composed });
}

export function NativeGlassThreadMenu({
  thread,
  inline,
  requestRename,
  onCloseAutoFocus,
  trigger,
}: NativeGlassThreadMenuProps) {
  const model = useThreadActionMenuModel({ thread, inline, requestRename });
  const { attach } = useNativeChromeSlot<HTMLButtonElement>("thread-menu", {
    label: MENU_LABEL,
    symbol: "ellipsis",
    order: 10,
    target: model.target,
    menu: toNativeChromeMenu(model),
  });
  return (
    <ThreadActionsMenu
      thread={thread}
      {...(inline === undefined ? {} : { inline })}
      {...(requestRename === undefined ? {} : { requestRename })}
      {...(onCloseAutoFocus === undefined ? {} : { onCloseAutoFocus })}
      trigger={(props) => (
        <GlassMenuTrigger props={props} attach={attach} render={trigger} />
      )}
    />
  );
}
