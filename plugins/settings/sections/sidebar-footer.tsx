import { DndContext } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { Icon } from "@bb/shared-ui/icon";
import { Button } from "@bb/shared-ui/button";
import { Switch } from "@bb/shared-ui/switch";
import { SettingsWithControl } from "@bb/shared-ui/settings-section";
import { useReorderDnd } from "@bb/shared-ui/use-reorder-dnd";
import { useSidebarSortable } from "@bb/shared-ui/sortable-motion";
import { PluginCompactIconMask } from "@bb/shared-ui/plugin-icon";
import { useObserve, useService } from "@get-bb/plugin/app";
import { LocalSettings, type FooterItemChoice } from "@get-bb/plugin/bb-only";
import { Icon as AppIcon } from "@get-bb/plugin/ui";

const NO_ITEMS: readonly FooterItemChoice[] = [];

export function SidebarFooterSettings() {
  const { sidebarFooter } = useService(LocalSettings);
  const items = useObserve(sidebarFooter.observe()).data ?? NO_ITEMS;
  const { dndContextProps, onClickCapture } = useReorderDnd({
    onDragEnd(event) {
      if (
        typeof event.active.id === "string" &&
        typeof event.over?.id === "string"
      )
        sidebarFooter.move(event.active.id, event.over.id);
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
            items={items.map((item) => item.id)}
            strategy={verticalListSortingStrategy}
          >
            {items.map((item) => (
              <FooterSettingsRow
                key={item.id}
                item={item}
                onVisibleChange={(visible) =>
                  sidebarFooter.setShown(item.id, visible)
                }
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>
    </SettingsWithControl>
  );
}

function FooterItemIcon({ item }: { item: FooterItemChoice }) {
  return item.iconUrl !== null ? (
    <PluginCompactIconMask url={item.iconUrl} />
  ) : (
    <AppIcon name={item.icon} className="size-4 shrink-0" aria-hidden="true" />
  );
}

function FooterSettingsRow({
  item,
  onVisibleChange,
}: {
  item: FooterItemChoice;
  onVisibleChange(visible: boolean): void;
}) {
  const { dragBindings, setNodeRef, style } = useSidebarSortable({
    id: item.id,
    disabled: false,
  });
  const { setActivatorNodeRef, attributes, listeners } = dragBindings;
  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-2 border-b border-border px-2 py-2 last:border-b-0"
      data-footer-setting={item.id}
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
      <FooterItemIcon item={item} />
      <span className="min-w-0 flex-1 truncate text-sm">{item.label}</span>
      <Switch
        checked={item.shown}
        disabled={!item.canShow}
        onCheckedChange={onVisibleChange}
        aria-label={`Show ${item.label} in footer`}
      />
    </div>
  );
}
