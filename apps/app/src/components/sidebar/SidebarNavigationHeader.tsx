import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { usePointerCoarse } from "@bb/shared-ui/hooks/use-pointer-coarse";
import { createLastKnownCache } from "@/lib/last-known-cache";
import { usePluginFrontendLoadingDeadlineReached } from "@/lib/plugin-frontend-boot-state";
import { replacementProviderKey } from "@/lib/plugin-replacement-preference";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import type { ExperimentalSidebarHeaderProps } from "@get-bb/plugin-sdk";
import { cn } from "@bb/shared-ui/lib/utils";
import { PluginReplacementSlot } from "@/components/plugin/PluginReplacementSlot";
import { appToast } from "@/components/ui/app-toast";
import { useSidebar } from "@/components/ui/sidebar";
import type { ExperimentalSidebarNavigationSlot } from "@/lib/plugin-slots";
import { useSidebarHeaderControlAxisClass } from "./SidebarChrome";
import type { ResolvedSidebarNavigation } from "./sidebarNavigationProvider";

const SIDEBAR_HEADER_SLOT_KIND = "sidebarHeader";
const DEFAULT_CONTROL_SIZE = 28;

function readControlSize(element: HTMLElement): number {
  const value = Number.parseFloat(
    getComputedStyle(element).getPropertyValue("--bb-sidebar-control-size"),
  );
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_CONTROL_SIZE;
}

const headerHeights = createLastKnownCache({
  prefix: "bb.sidebar-header-height",
  version: "1",
  maxEntries: 16,
  schema: z.number().nonnegative(),
});

export function useSidebarNavigationHeader(
  resolved: ResolvedSidebarNavigation,
  fitToContent: boolean,
) {
  const pointer = usePointerCoarse() ? "coarse" : "fine";
  const deadlineReached = usePluginFrontendLoadingDeadlineReached();
  if (fitToContent && resolved.kind === "loading") {
    const height =
      resolved.providerKey === null
        ? null
        : headerHeights.read(headerHeights.key(resolved.providerKey, pointer));
    return {
      headerSlot: height ? (
        <div aria-hidden="true" style={{ height }} />
      ) : undefined,
      deferList: height === null && !deadlineReached,
    };
  }
  if (
    resolved.kind !== "plugin" ||
    resolved.slot.headerComponent === undefined
  ) {
    return { headerSlot: undefined, deferList: false };
  }
  return {
    headerSlot: (
      <PluginNavigationHeader
        slot={resolved.slot}
        fallback={resolved.fallback}
        heightKey={
          fitToContent
            ? headerHeights.key(replacementProviderKey(resolved.slot), pointer)
            : null
        }
      />
    ),
    deferList: false,
  };
}

function HeaderSlot({
  slot,
  original,
  props,
  onCrash,
}: {
  slot: ExperimentalSidebarNavigationSlot;
  original: ReactNode;
  props: ExperimentalSidebarHeaderProps;
  onCrash?: (pluginId: string) => void;
}) {
  const Header = slot.headerComponent;
  if (Header === undefined) return original;
  return (
    <PluginReplacementSlot
      replacement={{ kind: "plugin", registration: slot }}
      original={original}
      slotKind={SIDEBAR_HEADER_SLOT_KIND}
      {...(onCrash === undefined ? {} : { onCrash })}
    >
      {() => <Header {...props} />}
    </PluginReplacementSlot>
  );
}

function PluginNavigationHeader({
  slot,
  fallback,
  heightKey,
}: {
  heightKey: string | null;
  slot: ExperimentalSidebarNavigationSlot;
  fallback: ExperimentalSidebarNavigationSlot | null;
}) {
  const { isCompactViewport } = useSidebar();
  const axisClass = useSidebarHeaderControlAxisClass();
  const slotRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({
    width: 0,
    controlSize: DEFAULT_CONTROL_SIZE,
  });

  useLayoutEffect(() => {
    const element = slotRef.current;
    if (element === null) return;
    let lastHeight = heightKey === null ? null : headerHeights.read(heightKey);
    const measure = (width: number) =>
      element.hidden
        ? null
        : {
            width,
            controlSize: readControlSize(element),
            height: heightKey === null ? 0 : element.offsetHeight,
          };
    const apply = (next: ReturnType<typeof measure>) => {
      if (next === null) return;
      if (heightKey !== null && next.width > 0 && next.height !== lastHeight) {
        headerHeights.write(heightKey, next.height);
        lastHeight = next.height;
      }
      setSize((current) =>
        current.width === next.width && current.controlSize === next.controlSize
          ? current
          : { width: next.width, controlSize: next.controlSize },
      );
    };
    const measureClientWidth = () =>
      measure(Math.floor(element.clientWidth - paddingOf(element)));
    apply(measureClientWidth());
    return observeSharedResize(element, {
      read: (entry) =>
        entry === undefined
          ? measureClientWidth()
          : measure(Math.floor(entry.contentRect.width)),
      write: apply,
    });
  }, [heightKey, isCompactViewport]);

  const props = {
    width: size.width,
    controlSize: size.controlSize,
    isCompactViewport,
  };
  const fallbackHeader =
    fallback?.headerComponent === undefined ? null : fallback.title;
  return (
    <div
      ref={slotRef}
      data-testid="sidebar-header-slot"
      data-sidebar-header-slot=""
      className={cn(
        "flex min-w-0 flex-1 items-center overflow-hidden",
        heightKey === null ? ["h-full", axisClass] : "min-h-0!",
      )}
    >
      <HeaderSlot
        slot={slot}
        props={props}
        original={
          fallback === null ? null : (
            <HeaderSlot slot={fallback} props={props} original={null} />
          )
        }
        onCrash={(pluginId) => {
          appToast.error("Sidebar header plugin crashed", {
            description:
              fallbackHeader === null
                ? `${slot.title} (${pluginId}) stopped working.`
                : `${slot.title} (${pluginId}) stopped working, so bb drew the ${fallbackHeader} header instead.`,
          });
        }}
      />
    </div>
  );
}

function paddingOf(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return (
    (Number.parseFloat(style.paddingLeft) || 0) +
    (Number.parseFloat(style.paddingRight) || 0)
  );
}
