import { DndContext } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { z } from "zod";
import { Icon } from "@bb/shared-ui/icon";
import { Button } from "@bb/shared-ui/button";
import { Switch } from "@bb/shared-ui/switch";
import { SettingsWithControl } from "@bb/shared-ui/settings-section";
import { useReorderDnd } from "@bb/shared-ui/use-reorder-dnd";
import { useSidebarSortable } from "@bb/shared-ui/sortable-motion";
import {
  arrangeFooterItems,
  footerPreferenceKey,
  pluginFooterItem,
  sidebarFooterOrderAtom,
  useSidebarFooterPreferences,
  type FooterItem,
} from "@/components/sidebar/sidebarFooterPreferences";
import { useSidebarNavigationPlacement } from "@/components/sidebar/sidebarNavigationProvider";
import { FooterItemIcon } from "@/components/plugin/PluginSidebarFooterItems";
import { PluginItemIcon, pluginIconName } from "@/components/plugin/PluginIcon";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { createRememberedPluginEntries } from "@/lib/remembered-plugin-entries";

const footerPluginEntrySchema = z.object({
  key: z.string().min(1),
  pluginId: z.string().min(1),
  label: z.string(),
  icon: z.string(),
  pluginItemIcon: z.boolean(),
});
type FooterPluginEntry = z.infer<typeof footerPluginEntrySchema>;

const rememberedFooterPluginItems = createRememberedPluginEntries(
  "settings-sidebar-footer-items",
  footerPluginEntrySchema,
);

interface PendingFooterRow {
  kind: "pending";
  key: string;
  label: string;
  entry: FooterPluginEntry;
}
type FooterSettingsRowItem = FooterItem | PendingFooterRow;

function useFooterSettingsRows(): readonly FooterSettingsRowItem[] {
  const sidebarFooterItems = usePluginSlotKind("sidebarFooterItems");
  const order = useAtomValue(sidebarFooterOrderAtom);
  const hasRail = useSidebarNavigationPlacement() === "rail";
  const live = useMemo(
    () =>
      sidebarFooterItems.map((slot): FooterPluginEntry => ({
        key: footerPreferenceKey(slot),
        pluginId: slot.pluginId,
        label: slot.label,
        icon: slot.icon,
        pluginItemIcon: slot.source === "sidebarFooterAction",
      })),
    [sidebarFooterItems],
  );
  const { entries } = rememberedFooterPluginItems.useEntries(live);
  const liveItems = new Map(
    sidebarFooterItems.map((slot) => [
      footerPreferenceKey(slot),
      pluginFooterItem(slot),
    ]),
  );
  return arrangeFooterItems({
    hasRail,
    pluginItems: entries.map(
      (entry): FooterSettingsRowItem =>
        liveItems.get(entry.key) ?? {
          kind: "pending",
          key: entry.key,
          label: entry.label,
          entry,
        },
    ),
    storedOrder: order,
  }).ordered;
}

export function SidebarFooterSettings() {
  const preferences = useSidebarFooterPreferences();
  const rows = useFooterSettingsRows();
  const shownKeys = new Set(
    rows
      .filter((item) => !preferences.hidden.includes(item.key))
      .slice(0, preferences.capacity ?? undefined)
      .map((item) => item.key),
  );
  const footerFull =
    preferences.capacity !== null && shownKeys.size >= preferences.capacity;
  const { dndContextProps, onClickCapture } = useReorderDnd({
    onDragEnd(event) {
      if (
        typeof event.active.id === "string" &&
        typeof event.over?.id === "string"
      )
        preferences.move(event.active.id, event.over.id);
    },
  });
  return (
    <SettingsWithControl
      label="Sidebar footer"
      description="Drag to reorder."
      controlPlacement="below"
    >
      <div
        className="rounded-md border border-border"
        onClickCapture={onClickCapture}
      >
        <DndContext {...dndContextProps}>
          <SortableContext
            items={rows.map((item) => item.key)}
            strategy={verticalListSortingStrategy}
          >
            {rows.map((item) =>
              item.kind === "pending" ? (
                <FooterSettingsRow
                  key={item.key}
                  item={item}
                  visible={shownKeys.has(item.key)}
                  disabled
                  onVisibleChange={() => undefined}
                />
              ) : (
                <FooterSettingsRow
                  key={item.key}
                  item={item}
                  visible={shownKeys.has(item.key)}
                  disabled={footerFull && !shownKeys.has(item.key)}
                  onVisibleChange={(visible) =>
                    visible
                      ? preferences.addToFooter(item.key)
                      : preferences.hideFromFooter(item.key)
                  }
                />
              ),
            )}
          </SortableContext>
        </DndContext>
      </div>
    </SettingsWithControl>
  );
}

function FooterSettingsRow({
  item,
  visible,
  disabled,
  onVisibleChange,
}: {
  item: FooterSettingsRowItem;
  visible: boolean;
  disabled: boolean;
  onVisibleChange(visible: boolean): void;
}) {
  const { dragBindings, setNodeRef, style } = useSidebarSortable({
    id: item.key,
    disabled: item.kind === "pending",
  });
  const { setActivatorNodeRef, attributes, listeners } = dragBindings;
  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-2 border-b border-border px-2 py-2 last:border-b-0"
      data-footer-setting={item.key}
    >
      <Button
        variant="ghost"
        size="icon"
        className="size-7 touch-none text-muted-foreground"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${item.label}`}
      >
        <Icon name="DragDropVertical" className="size-4" />
      </Button>
      {item.kind === "pending" ? (
        <PendingFooterItemIcon entry={item.entry} />
      ) : (
        <FooterItemIcon item={item} />
      )}
      <span className="min-w-0 flex-1 truncate text-sm">{item.label}</span>
      <Switch
        checked={visible}
        disabled={disabled}
        onCheckedChange={onVisibleChange}
        aria-label={`Show ${item.label} in footer`}
      />
    </div>
  );
}

function PendingFooterItemIcon({ entry }: { entry: FooterPluginEntry }) {
  return entry.pluginItemIcon ? (
    <PluginItemIcon pluginId={entry.pluginId} icon={entry.icon} />
  ) : (
    <Icon
      name={pluginIconName(entry.icon)}
      className="size-4 shrink-0"
      aria-hidden="true"
    />
  );
}
