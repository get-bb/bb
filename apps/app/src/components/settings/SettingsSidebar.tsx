import {
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { cn } from "@bb/shared-ui/lib/utils";
import { SectionSidebar } from "@/components/sidebar/SectionSidebar";
import { useSidebarHeaderControlAxisClass } from "@/components/sidebar/SidebarChrome";
import { useCloseMobileSidebar, useSidebar } from "@/components/ui/sidebar.js";
import {
  useAppCommandContext,
  useAppCommandHandler,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { MACOS_APP_REGION_NO_DRAG_CLASS } from "@/lib/bb-desktop";
import { canOpenNativeScreen, shellOpenNative } from "@/lib/native-shell";
import {
  getSettingsTargetPath,
  SETTINGS_SEARCH_ANCHOR_STATE_KEY,
} from "@/lib/settings-sections";
import type {
  HiddenSettings,
  PluginSettingSearchEntry,
} from "@/settings-frame/settings-search";
import { SettingsSidebarFrame } from "@/settings-frame/SettingsSidebarFrame";
import { HiddenSettingsCollector } from "./HiddenSettingsCollector";
import { useSettingsNavState, type SettingsNavState } from "./settings-nav";
import { usePluginSettingSearch } from "./usePluginSettingSearch";

interface SettingsSidebarProps {
  backTo: string | null;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  isResizing: boolean;
}

type SettingsSidebarNavigation = Pick<
  SettingsNavState,
  "activePluginId" | "activeSection" | "pluginEntries" | "sections"
>;

export interface SettingsSidebarPluginSettingSearch {
  entries: readonly PluginSettingSearchEntry[];
  isLoading: boolean;
  onActivate: () => void;
}

interface SettingsSidebarContentProps extends SettingsSidebarProps {
  hiddenSettings: HiddenSettings;
  navigation: SettingsSidebarNavigation;
  pluginSettingSearch: SettingsSidebarPluginSettingSearch;
  testIdPrefix?: string;
}

function useFocusSettingsSearchShortcut(
  inputRef: RefObject<HTMLInputElement | null>,
): void {
  const { isCompactViewport, open, setOpen } = useSidebar();
  useAppCommandContext("settingsPage", true);
  useAppCommandHandler("settings.search", () => {
    if (isCompactViewport) return false;
    if (open) {
      inputRef.current?.focus();
      return true;
    }
    setOpen(true);
    window.requestAnimationFrame(() => inputRef.current?.focus());
    return true;
  });
}

export function SettingsSidebarContent({
  backTo,
  onResizeMouseDown,
  hiddenSettings,
  isResizing,
  navigation,
  pluginSettingSearch,
  testIdPrefix = "settings",
}: SettingsSidebarContentProps) {
  const { activePluginId, activeSection, pluginEntries, sections } = navigation;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const closeOnMobile = useCloseMobileSidebar();
  const inputRef = useRef<HTMLInputElement>(null);
  const axisClass = useSidebarHeaderControlAxisClass();
  const shortcut = useAppCommandShortcut("settings.search");
  useFocusSettingsSearchShortcut(inputRef);
  const plugins = useMemo(
    () =>
      pluginEntries.map((entry) => ({
        ...entry,
        to: getSettingsTargetPath({ pluginId: entry.id }),
      })),
    [pluginEntries],
  );

  return (
    <SettingsSidebarFrame
      activePluginId={activePluginId}
      activeSection={activeSection}
      hiddenSettings={hiddenSettings}
      plugins={plugins}
      pluginSettings={pluginSettingSearch}
      searchField={{
        className: cn(MACOS_APP_REGION_NO_DRAG_CLASS, axisClass),
        inputRef,
        onFocus: pluginSettingSearch.onActivate,
        shortcut,
      }}
      sections={sections}
      onOpen={(to, anchor) => {
        closeOnMobile();
        void navigate(to, {
          replace: pathname === to,
          state:
            anchor === null
              ? null
              : { [SETTINGS_SEARCH_ANCHOR_STATE_KEY]: anchor },
        });
      }}
      onOpenDeviceSettings={
        canOpenNativeScreen()
          ? () => {
              closeOnMobile();
              shellOpenNative("device-settings");
            }
          : null
      }
      layout={({ header, children }) => (
        <SectionSidebar
          backTo={backTo}
          title="Settings"
          isResizing={isResizing}
          onResizeMouseDown={onResizeMouseDown}
          testIdPrefix={testIdPrefix}
          headerSlot={header}
        >
          {children}
        </SectionSidebar>
      )}
    />
  );
}

export function SettingsSidebar({
  backTo,
  onResizeMouseDown,
  isResizing,
}: SettingsSidebarProps) {
  const navigation = useSettingsNavState();
  const [hiddenSettings, setHiddenSettings] = useState<HiddenSettings>({});
  const [searchActivated, setSearchActivated] = useState(false);
  const pluginSettings = usePluginSettingSearch({
    enabled: searchActivated,
    pluginEntries: navigation.pluginEntries,
  });

  return (
    <>
      <HiddenSettingsCollector
        onChange={setHiddenSettings}
        sections={navigation.sections}
      />
      <SettingsSidebarContent
        backTo={backTo}
        isResizing={isResizing}
        navigation={navigation}
        onResizeMouseDown={onResizeMouseDown}
        pluginSettingSearch={{
          entries: pluginSettings.entries,
          isLoading: pluginSettings.isLoading,
          onActivate: () => setSearchActivated(true),
        }}
        hiddenSettings={hiddenSettings}
      />
    </>
  );
}
