import type { PluginProviderIconRegistration } from "@get-bb/plugin-sdk/app";
import type { CSSProperties, ComponentType } from "react";
import { createElement } from "react";
import { isPresentationTintColor, type ProviderInfo } from "@bb/domain";
import { ProviderIcon } from "@/components/plugin/ProviderIcon";

export type ProviderIconComponent = ComponentType<{
  className?: string;
  model?: string | null;
  threadId?: string;
}>;

interface ProviderIconInfo {
  icon: ProviderIconComponent;
  ariaLabel: string;
}

interface ProviderIconSource {
  logoUrl: string | null;
  icon?: { glyph: string };
  family?: string;
  displayName?: string;
}

const providerIcons = new Map<string, ProviderIconComponent>();

export function getProviderIconInfo(
  providerKind: PluginProviderIconRegistration["providerKind"],
  providerId: string,
  source: ProviderIconSource | null = null,
): ProviderIconInfo {
  const cacheKey = JSON.stringify([
    providerKind,
    providerId,
    source?.logoUrl,
    source?.icon?.glyph,
  ]);
  let icon = providerIcons.get(cacheKey);
  if (icon === undefined) {
    const ResolvedProviderIcon: ProviderIconComponent = ({
      className,
      threadId,
      model,
    }) =>
      createElement(ProviderIcon, {
        providerKind,
        provider: {
          id: providerId,
          logoUrl: source?.logoUrl,
          icon: source?.icon,
        },
        className,
        threadId,
        model,
      });
    icon = ResolvedProviderIcon;
    providerIcons.set(cacheKey, icon);
  }
  return {
    icon,
    ariaLabel:
      source?.displayName ??
      (source?.family === "acp" ? "ACP provider" : providerId),
  };
}

export function getProviderIconTintStyle(
  provider: Pick<ProviderInfo, "strings"> | undefined,
): CSSProperties | undefined {
  const tint = provider?.strings?.iconTint;
  if (
    tint === undefined ||
    !isPresentationTintColor(tint.light) ||
    !isPresentationTintColor(tint.dark)
  ) {
    return undefined;
  }
  return { color: `light-dark(${tint.light.trim()}, ${tint.dark.trim()})` };
}
