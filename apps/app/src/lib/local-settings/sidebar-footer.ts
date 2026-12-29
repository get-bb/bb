import {
  getAppIcon,
  getPluginAssetIcon,
  subscribeAppIcons,
  subscribePluginAssetIcons,
} from "@bb/shared-ui/icon-registry";
import { isBuiltinIconName } from "@bb/shared-ui/icon";
import type { FooterItemChoice } from "@get-bb/plugin-sdk/internal/graph-types";
import { pluginIconName } from "@/components/plugin/PluginIcon";
import {
  arrangeSidebarFooter,
  sidebarFooterCapacityAtom,
  sidebarFooterHiddenAtom,
  sidebarFooterOrderAtom,
  type FooterItem,
} from "@/components/sidebar/sidebarFooterPreferences";
import { createSidebarNavigationPlacement } from "@/components/sidebar/sidebarNavigationProvider";
import { pluginLogoStore } from "@/lib/plugin-logos";
import { pluginSlotStore } from "@/lib/plugin-slots";
import { derive, ofAtom, type JotaiStore } from "./observables";

function footerItemIcon(
  item: FooterItem,
): Pick<FooterItemChoice, "icon" | "iconUrl"> {
  if (
    item.kind === "builtin" ||
    item.slot.source !== "sidebarFooterAction" ||
    isBuiltinIconName(item.icon) ||
    getAppIcon(item.icon) !== undefined ||
    getPluginAssetIcon(item.icon) !== undefined
  )
    return { icon: pluginIconName(item.icon), iconUrl: null };
  const branding = pluginLogoStore.getSnapshot().get(item.slot.pluginId);
  return {
    icon: pluginIconName(branding?.icon ?? null),
    iconUrl: branding?.compactIconUrl ?? null,
  };
}

export function createSidebarFooterChoices(store: JotaiStore) {
  const slots = pluginSlotStore("sidebarFooterItems");
  const placement = createSidebarNavigationPlacement(store);
  const arrange = () =>
    arrangeSidebarFooter({
      sidebarFooterItems: slots.getSnapshot(),
      order: store.get(sidebarFooterOrderAtom),
      setOrder: (order) => store.set(sidebarFooterOrderAtom, order),
      hidden: store.get(sidebarFooterHiddenAtom),
      setHidden: (update) => store.set(sidebarFooterHiddenAtom, update),
      capacity: store.get(sidebarFooterCapacityAtom),
      hasRail: placement.getSnapshot().data === "rail",
    });
  let icons = 0;
  const iconStore = {
    getSnapshot: () => icons,
    subscribe(listener: () => void) {
      const changed = () => {
        icons += 1;
        listener();
      };
      const stops = [
        subscribeAppIcons(changed),
        subscribePluginAssetIcons(changed),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
  return {
    items: derive(
      [
        slots,
        placement,
        pluginLogoStore,
        iconStore,
        ofAtom(store, sidebarFooterOrderAtom),
        ofAtom(store, sidebarFooterHiddenAtom),
        ofAtom(store, sidebarFooterCapacityAtom),
      ],
      (): readonly FooterItemChoice[] => {
        const { items, footer, isFull } = arrange();
        return items.map((item) => {
          const shown = footer.includes(item);
          return {
            id: item.key,
            label: item.label,
            ...footerItemIcon(item),
            shown,
            canShow: shown || !isFull,
          };
        });
      },
    ),
    setShown(id: string, shown: boolean): void {
      const footer = arrange();
      if (shown) footer.addToFooter(id);
      else footer.hideFromFooter(id);
    },
    move: (id: string, overId: string) => arrange().move(id, overId),
  };
}
