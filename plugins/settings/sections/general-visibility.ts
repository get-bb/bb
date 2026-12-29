import { useService } from "@get-bb/plugin/app";
import { LocalSettings } from "@get-bb/plugin/bb-only";
import { useServers } from "@get-bb/plugin/ui";
import type { SettingsVisibilityProps } from "../contract";
import { useCliCommandStatus } from "../shared/cli";
import { withQueries } from "../shared/queries";
import { useReportVisibility } from "../shared/visibility";
import { localhostLinkRewriteDescription } from "./localhost-link-rewrite";

export function useAsksBeforeQuitting(): boolean {
  const { isDesktop } = useService(LocalSettings);
  const servers = useServers()?.servers ?? [];
  return (
    isDesktop &&
    servers.some((server) => server.active && server.kind === "local")
  );
}

function ReportGeneralVisibility({ onHiddenChange }: SettingsVisibilityProps) {
  const { hasAppBrowser } = useService(LocalSettings);
  useReportVisibility(
    {
      "Ask before quitting": useAsksBeforeQuitting(),
      "Open links in the in-app browser": hasAppBrowser,
      "Rewrite localhost links":
        localhostLinkRewriteDescription(window.location.hostname) !== null,
      "bb CLI": useCliCommandStatus().data?.supported ?? false,
    },
    onHiddenChange,
  );
  return null;
}

export const GeneralVisibility = withQueries(ReportGeneralVisibility);
