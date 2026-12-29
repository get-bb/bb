import { useEffect, useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { AppTheme } from "@bb/domain";
import { systemThemeQueryOptions } from "@/hooks/queries/system-settings-queries";
import { refreshThemeColorMeta } from "@/hooks/useTheme";
import {
  clearResolvedCodeThemePreview,
  previewResolvedCodeTheme,
} from "@/lib/code-theme";
import {
  clearAppThemePreview,
  previewAppThemeCss,
  resolveAppThemeCss,
} from "@/lib/themes";

export interface AppThemePreview {
  prefetchThemes(themeIds: readonly string[]): void;
  previewTheme(themeId: string | null): void;
}

function clearPreview(): void {
  clearAppThemePreview();
  clearResolvedCodeThemePreview();
  refreshThemeColorMeta();
}

function showPreview(theme: AppTheme): void {
  previewAppThemeCss(resolveAppThemeCss(theme));
  previewResolvedCodeTheme(theme.resolvedCodeTheme);
  refreshThemeColorMeta();
}

export function createAppThemePreview(
  queryClient: QueryClient,
): AppThemePreview {
  let latest = 0;
  return {
    prefetchThemes(themeIds) {
      for (const themeId of themeIds) {
        void queryClient.prefetchQuery(systemThemeQueryOptions(themeId));
      }
    },
    previewTheme(themeId) {
      latest += 1;
      const request = latest;
      if (themeId === null) {
        clearPreview();
        return;
      }
      void queryClient.fetchQuery(systemThemeQueryOptions(themeId)).then(
        (theme) => {
          if (latest === request) showPreview(theme);
        },
        () => {},
      );
    },
  };
}

export function useAppThemePreview(): AppThemePreview {
  const queryClient = useQueryClient();
  const preview = useMemo(
    () => createAppThemePreview(queryClient),
    [queryClient],
  );
  useEffect(() => () => preview.previewTheme(null), [preview]);
  return preview;
}
