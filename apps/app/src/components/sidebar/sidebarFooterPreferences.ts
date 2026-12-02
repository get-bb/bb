import { type RefObject, useLayoutEffect } from "react";
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import {
  usePluginSlotKind,
  type PluginSidebarFooterItemSlot,
} from "@/lib/plugin-slots";
import { createSyncedPreferenceAtom } from "@/lib/ui-preferences/synced-preference-atom";
import { createLastKnownPreferenceStore } from "@/lib/ui-preferences/last-known-preference-store";
import { arrangeByStoredOrder, reorderStoredOrder } from "@/lib/stored-order";
import { useSidebarNavigationPlacement } from "./sidebarNavigationProvider";

export const sidebarFooterOrderAtom = createSyncedPreferenceAtom(
  "sidebar.footerOrder",
  createLastKnownPreferenceStore(
    "sidebar.footerOrder",
    "bb.ui-preference.sidebar.footerOrder",
  ),
);
export const sidebarFooterHiddenAtom = createSyncedPreferenceAtom(
  "sidebar.hiddenFooterItems",
  createLastKnownPreferenceStore(
    "sidebar.hiddenFooterItems",
    "bb.ui-preference.sidebar.hiddenFooterItems",
  ),
);
export const SIDEBAR_FOOTER_MORE_ID = "sidebar-footer-more";
export const sidebarFooterCapacityAtom = atom<number | null>(null);

export function useMeasureSidebarFooterCapacity(
  rowRef: RefObject<HTMLElement | null>,
  moreRef: RefObject<HTMLElement | null>,
) {
  const setCapacity = useSetAtom(sidebarFooterCapacityAtom);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const more = moreRef.current;
    if (!row || !more) return;
    const measure = (): number | null => {
      const width = row.getBoundingClientRect().width;
      const controlWidth = more.getBoundingClientRect().width;
      if (width === 0 || controlWidth === 0) return null;
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      return Math.max(0, Math.floor((width + gap) / (controlWidth + gap)) - 1);
    };
    const apply = (capacity: number | null) => {
      if (capacity !== null) setCapacity(capacity);
    };
    apply(measure());
    return observeSharedResize([row, more], { read: measure, write: apply });
  }, [rowRef, moreRef, setCapacity]);
}

export type BuiltinFooterId = "settings" | "mobile" | "report-bug";
export type FooterItem = { key: string; label: string; icon: string } & (
  | { kind: "builtin"; id: BuiltinFooterId }
  | { kind: "plugin"; slot: PluginSidebarFooterItemSlot }
);
const SETTINGS_FOOTER_ITEM: FooterItem = {
  kind: "builtin",
  id: "settings",
  key: "builtin:settings",
  label: "Settings",
  icon: "Settings",
};

export function footerPreferenceKey(item: {
  pluginId: string;
  id: string;
}): string {
  return `plugin:${encodeURIComponent(item.pluginId)}/${encodeURIComponent(item.id)}`;
}

const MOBILE_FOOTER_ITEM: FooterItem = {
  kind: "builtin",
  id: "mobile",
  key: "builtin:mobile",
  label: "Mobile apps",
  icon: "Smartphone",
};
const REPORT_BUG_FOOTER_ITEM: FooterItem = {
  kind: "builtin",
  id: "report-bug",
  key: "builtin:report-bug",
  label: "Report a bug",
  icon: "Bug",
};

export function arrangeFooterItems<PluginItem extends { key: string }>({
  hasRail,
  pluginItems,
  storedOrder,
}: {
  hasRail: boolean;
  pluginItems: readonly PluginItem[];
  storedOrder: readonly string[];
}) {
  return arrangeByStoredOrder<FooterItem | PluginItem>({
    items: [
      ...(hasRail ? [] : [SETTINGS_FOOTER_ITEM]),
      MOBILE_FOOTER_ITEM,
      ...pluginItems,
      REPORT_BUG_FOOTER_ITEM,
    ],
    storedOrder,
    getId: (item) => item.key,
  });
}

export function pluginFooterItem(
  slot: PluginSidebarFooterItemSlot,
): FooterItem {
  return {
    kind: "plugin",
    key: footerPreferenceKey(slot),
    label: slot.label,
    icon: slot.icon,
    slot,
  };
}

export function useSidebarFooterPreferences() {
  const sidebarFooterItems = usePluginSlotKind("sidebarFooterItems");
  const [order, setOrder] = useAtom(sidebarFooterOrderAtom);
  const [hidden, setHidden] = useAtom(sidebarFooterHiddenAtom);
  const capacity = useAtomValue(sidebarFooterCapacityAtom);
  const hasRail = useSidebarNavigationPlacement() === "rail";
  const { ordered, normalizedOrder } = arrangeFooterItems({
    hasRail,
    pluginItems: sidebarFooterItems.map(pluginFooterItem),
    storedOrder: order,
  });
  const footer = ordered
    .filter((item) => !hidden.includes(item.key))
    .slice(0, capacity ?? undefined);
  const more = ordered.filter((item) => !footer.includes(item));
  const isFull = capacity !== null && footer.length >= capacity;
  return {
    items: ordered,
    hidden,
    footer,
    more,
    capacity,
    isFull,
    hideFromFooter(key: string) {
      setHidden((previous) => [...new Set([...previous, key])]);
    },
    removeFromFooter(key: string) {
      setHidden((previous) => [
        ...new Set([...previous, ...more.map((item) => item.key), key]),
      ]);
    },
    addToFooter(key: string) {
      if (isFull) return;
      const last = footer.at(-1)?.key;
      const rest = normalizedOrder.filter((id) => id !== key);
      const index = last === undefined ? 0 : rest.indexOf(last) + 1;
      setOrder([...rest.slice(0, index), key, ...rest.slice(index)]);
      setHidden((previous) => previous.filter((id) => id !== key));
    },
    setFooterShown(shown: boolean) {
      setHidden((previous) => {
        const keys = ordered.map((item) => item.key);
        const others = previous.filter((id) => !keys.includes(id));
        return shown ? others : [...others, ...keys];
      });
    },
    move(activeId: string, overId: string) {
      const zone =
        [footer, more].find((items) =>
          [activeId, overId].every((id) =>
            items.some((item) => item.key === id),
          ),
        ) ?? ordered;
      const next = reorderStoredOrder({
        activeId,
        overId,
        order: normalizedOrder,
        visibleIds: zone.map((item) => item.key),
      });
      if (next) setOrder(next);
    },
  };
}
