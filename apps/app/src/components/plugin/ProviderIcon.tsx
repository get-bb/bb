import {
  Component,
  createContext,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  ExperimentalProviderIconLabelInput,
  ExperimentalProviderIconProps,
} from "@get-bb/plugin-sdk/app";
import { isPresentationTintColor } from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import { usePluginCss } from "@/lib/plugin-css";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  getPluginSlotSnapshot,
  subscribePluginSlots,
} from "@/lib/plugin-slots";
import { PluginContext } from "./plugin-context";

const ProviderIconAncestors = createContext<readonly string[]>([]);

class ProviderIconErrorBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function useProviderIconSlot(
  providerKind: ExperimentalProviderIconProps["providerKind"],
  providerId: string,
) {
  return useSyncExternalStore(
    subscribePluginSlots,
    () => {
      const icons = getPluginSlotSnapshot().providerIcons;
      return (
        icons.find(
          (entry) =>
            entry.providerKind === providerKind &&
            entry.providerId === providerId,
        ) ??
        icons.find(
          (entry) =>
            entry.providerKind === "all" && entry.providerId === providerId,
        )
      );
    },
    () => undefined,
  );
}

function modelLabelOf(
  slot: ReturnType<typeof useProviderIconSlot>,
  model: string,
): string | null {
  try {
    return slot?.modelLabel?.(model) ?? null;
  } catch (error) {
    console.error(
      `plugin ${slot?.pluginId}: modelLabel for "${slot?.providerId}" failed`,
      error,
    );
    return null;
  }
}

export function useProviderIconLabel({
  providerKind,
  provider,
  model,
}: ExperimentalProviderIconLabelInput): string {
  const slot = useProviderIconSlot(providerKind, provider.id);
  const label = model == null ? null : modelLabelOf(slot, model);
  return label ? `${provider.displayName}, ${label}` : provider.displayName;
}

export function useProviderCompactActivity(
  providerId: string | null,
  pluginId: string | null,
) {
  const slot = useProviderIconSlot("agent", providerId ?? "");
  return (
    slot?.activity === "compact" && slot.pluginId === (pluginId ?? providerId)
  );
}

export function ProviderThreadHeader({
  providerId,
  threadId,
}: {
  providerId: string;
  threadId: string;
}) {
  const slot = useProviderIconSlot("agent", providerId);
  const Control = slot?.threadHeader;
  usePluginCss(Control && slot ? slot.pluginId : null);
  if (!Control || !slot) return null;
  return (
    <ProviderIconErrorBoundary
      key={slot.pluginId + ":" + slot.generation + ":" + threadId}
      fallback={null}
    >
      <PluginContext.Provider value={slot.pluginId}>
        <Control threadId={threadId} />
      </PluginContext.Provider>
    </ProviderIconErrorBoundary>
  );
}

export function ProviderIcon({
  providerKind,
  provider,
  fallback = "Code",
  model,
  threadId,
  className,
  "aria-hidden": ariaHidden,
  "aria-label": ariaLabel,
}: ExperimentalProviderIconProps) {
  const { id: providerId, logoUrl, icon } = provider;
  const glyph = typeof icon === "string" ? icon : icon?.glyph;
  const tint = provider.strings?.iconTint;
  const providerKey = `${providerKind}:${providerId}`;
  const ancestors = useContext(ProviderIconAncestors);
  const slot = useProviderIconSlot(providerKind, providerId);
  usePluginCss(slot?.pluginId ?? null);
  const image =
    logoUrl == null
      ? undefined
      : `url("${logoUrl.replace(/["\\]/gu, "\\$&")}")`;
  const declared =
    image === undefined ? (
      <Icon
        name={glyph ?? fallback}
        fallback={fallback}
        className="size-full"
        aria-hidden="true"
      />
    ) : (
      <span
        data-provider-logo={logoUrl}
        className="inline-block size-full shrink-0 bg-current"
        style={{
          maskImage: image,
          WebkitMaskImage: image,
          maskRepeat: "no-repeat",
          WebkitMaskRepeat: "no-repeat",
          maskPosition: "center",
          WebkitMaskPosition: "center",
          maskSize: "contain",
          WebkitMaskSize: "contain",
        }}
      />
    );
  const CustomIcon =
    slot !== undefined && !ancestors.includes(providerKey)
      ? slot.icon
      : undefined;
  return (
    <span
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center",
        CustomIcon === undefined && "min-h-max min-w-max",
        className,
      )}
      style={
        tint != null &&
        isPresentationTintColor(tint.light) &&
        isPresentationTintColor(tint.dark)
          ? { color: `light-dark(${tint.light.trim()}, ${tint.dark.trim()})` }
          : undefined
      }
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaHidden ?? (ariaLabel ? undefined : true)}
    >
      {slot !== undefined && CustomIcon !== undefined ? (
        <ProviderIconAncestors.Provider value={[...ancestors, providerKey]}>
          <ProviderIconErrorBoundary
            key={`${slot.pluginId}:${slot.generation}:${providerKey}`}
            fallback={declared}
          >
            <PluginContext.Provider value={slot.pluginId}>
              <CustomIcon
                threadId={threadId}
                className="size-full"
                model={model ?? undefined}
              />
            </PluginContext.Provider>
          </ProviderIconErrorBoundary>
        </ProviderIconAncestors.Provider>
      ) : (
        declared
      )}
    </span>
  );
}
