import { getUiLocale, uiLocaleTag } from "@/lib/ui-i18n";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PluginMarketplace } from "@bb/server-contract";
import { Badge } from "@bb/shared-ui/badge";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { Switch } from "@bb/shared-ui/switch";
import { SettingsSection } from "@bb/shared-ui/settings-section";
import { appToast } from "@/components/ui/app-toast";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb/shared-ui/confirm-delete-dialog";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";
import { invalidatePluginMarketplaces } from "@/hooks/cache-owners/plugin-cache-owner";
import {
  addPluginMarketplace,
  refreshPluginMarketplaces,
  removePluginMarketplace,
  setPluginMarketplaceEnabled,
  usePluginMarketplaces,
} from "@/hooks/queries/plugin-catalog-queries";

const SOURCE_PLACEHOLDER = "https://example.com/marketplace.json";
const SUBDIRECTORY_PLACEHOLDER = "Subdirectory (optional)";

function formatRefreshedAt(marketplace: PluginMarketplace): string {
  if (!marketplace.enabled) {
    return "Disabled. Not refreshed, and its plugins are hidden";
  }
  if (marketplace.lastError !== null) {
    return `Last refresh failed: ${marketplace.lastError}`;
  }
  if (marketplace.lastRefreshAt === null) return "Never refreshed";
  return getUiLocale() === "ja"
    ? `更新日時：${new Date(marketplace.lastRefreshAt).toLocaleString(uiLocaleTag())}`
    : `Refreshed ${new Date(marketplace.lastRefreshAt).toLocaleString(uiLocaleTag())}`;
}

export function MarketplacesSettingsSection() {
  const queryClient = useQueryClient();
  const [source, setSource] = useState("");
  const [subdirectory, setSubdirectory] = useState("");
  const isGitSource = source.trimStart().startsWith("git:");
  const [removing, setRemoving] = useState<PluginMarketplace | null>(null);
  const marketplacesQuery = usePluginMarketplaces({ enabled: true });
  const marketplaces = marketplacesQuery.data ?? [];

  const invalidate = () => invalidatePluginMarketplaces({ queryClient });

  const add = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (value: { source: string; subdirectory: string | null }) =>
      addPluginMarketplace(fetch, value),
    onSuccess: (marketplace) => {
      setSource("");
      setSubdirectory("");
      invalidate();
      appToast.success(`Added ${marketplace.displayName}`, {
        description: `${marketplace.entryCount} plugins listed. Adding a marketplace installs nothing.`,
      });
    },
    onError: (error) => {
      appToast.error("Adding the marketplace failed", {
        description: pluginAdminErrorMessage(error),
      });
    },
  });

  const refresh = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (name: string) => refreshPluginMarketplaces(fetch, name),
    onSuccess: (results) => {
      invalidate();
      const failed = results.filter((result) => !result.ok);
      if (failed.length === 0) {
        appToast.success("Marketplace refreshed");
        return;
      }
      appToast.error("Refreshing the marketplace failed", {
        description: `${failed[0]?.error ?? "Unknown error"}. The last catalog bb validated is still in use.`,
      });
    },
    onError: (error) => {
      appToast.error("Refreshing the marketplace failed", {
        description: pluginAdminErrorMessage(error),
      });
    },
  });

  const setEnabled = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (value: { name: string; enabled: boolean }) =>
      setPluginMarketplaceEnabled(fetch, value),
    onSuccess: () => invalidate(),
    onError: (error, value) => {
      appToast.error(
        value.enabled
          ? "Enabling the marketplace failed"
          : "Disabling the marketplace failed",
        { description: pluginAdminErrorMessage(error) },
      );
    },
  });

  const remove = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (name: string) => removePluginMarketplace(fetch, name),
    onSuccess: (result) => {
      setRemoving(null);
      invalidate();
      appToast.success("Marketplace removed", {
        description:
          result.convertedPluginIds.length === 0
            ? undefined
            : `Kept as direct installs: ${result.convertedPluginIds.join(", ")}`,
      });
    },
    onError: (error) => {
      appToast.error("Removing the marketplace failed", {
        description: pluginAdminErrorMessage(error),
      });
    },
  });

  return (
    <SettingsSection
      title="Plugin marketplaces"
      description="bb reads plugin catalogs from these marketplaces. Adding one validates and caches its catalog; it never installs, updates, or runs plugin code."
      bodyClassName="border-0 bg-transparent p-0"
    >
      <div className="space-y-1.5">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Input
              value={source}
              aria-label="Marketplace source"
              placeholder={SOURCE_PLACEHOLDER}
              className="h-8 font-mono text-xs"
              onChange={(event) => setSource(event.target.value)}
            />
            {isGitSource ? (
              <Input
                value={subdirectory}
                aria-label="Marketplace subdirectory"
                placeholder={SUBDIRECTORY_PLACEHOLDER}
                className="h-8 font-mono text-xs"
                onChange={(event) => setSubdirectory(event.target.value)}
              />
            ) : null}
          </div>
          <Button
            type="button"
            size="sm"
            disabled={source.trim().length === 0 || add.isPending}
            onClick={() =>
              add.mutate({
                source: source.trim(),
                subdirectory:
                  isGitSource && subdirectory.trim().length > 0
                    ? subdirectory.trim()
                    : null,
              })
            }
          >
            {add.isPending ? "Adding…" : "Add"}
          </Button>
        </div>
        <p className="text-2xs text-subtle-foreground">
          {getUiLocale() === "ja" ? (
            <>
              bbサーバーのマシン上にあるhttpsマニフェストURL、
              <code>git:&lt;url&gt;[@&lt;ref&gt;]</code>、または
              <code>path:&lt;directory&gt;</code>を指定します。
              {isGitSource
                ? "リポジトリがmarketplace.jsonをルート外に置いている場合はサブディレクトリを指定してください。"
                : null}
            </>
          ) : (
            <>
              An https manifest URL, <code>git:&lt;url&gt;[@&lt;ref&gt;]</code>,
              or <code>path:&lt;directory&gt;</code> on the bb server&rsquo;s
              machine.
              {isGitSource
                ? " Set a subdirectory when the repository keeps marketplace.json outside its root."
                : null}
            </>
          )}
        </p>
      </div>

      <ul className="space-y-2 pt-3">
        {marketplaces.map((marketplace) => (
          <li
            key={marketplace.name}
            className="flex items-start gap-3 rounded-md border border-border p-3"
          >
            <div
              className={
                marketplace.enabled
                  ? "min-w-0 flex-1 space-y-1"
                  : "min-w-0 flex-1 space-y-1 opacity-60"
              }
            >
              <div className="flex items-center gap-2 text-sm text-foreground">
                {marketplace.displayName}
                <span className="font-mono text-2xs text-subtle-foreground">
                  {marketplace.name}
                </span>
                {marketplace.official ? (
                  <Badge variant="outline" className="text-2xs font-normal">
                    Official
                  </Badge>
                ) : null}
              </div>
              <p className="truncate font-mono text-2xs text-subtle-foreground">
                {marketplace.source}
                {marketplace.subdirectory === null
                  ? null
                  : getUiLocale() === "ja"
                    ? ` ・ サブディレクトリ ${marketplace.subdirectory}`
                    : ` · subdirectory ${marketplace.subdirectory}`}
              </p>
              <p className="text-2xs text-subtle-foreground">
                {getUiLocale() === "ja"
                  ? `${marketplace.entryCount}個のプラグイン · ${formatRefreshedAt(marketplace)}`
                  : `${marketplace.entryCount} plugins · ${formatRefreshedAt(marketplace)}`}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {marketplace.canDisable ? (
                <Switch
                  checked={marketplace.enabled}
                  disabled={setEnabled.isPending}
                  aria-label={`Enable ${marketplace.displayName}`}
                  onCheckedChange={(enabled) =>
                    setEnabled.mutate({ name: marketplace.name, enabled })
                  }
                />
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={refresh.isPending || !marketplace.enabled}
                aria-label={`Refresh ${marketplace.displayName}`}
                onClick={() => refresh.mutate(marketplace.name)}
              >
                Refresh
              </Button>
              {marketplace.official ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Remove ${marketplace.displayName}`}
                  onClick={() => setRemoving(marketplace)}
                >
                  Remove
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>

      <ConfirmDeleteDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setRemoving(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title={`Remove ${removing?.displayName ?? "marketplace"}?`}
          description="Its catalog and cached icons are deleted. Plugins installed from it keep running as direct installs and keep checking for updates from their recorded source."
          confirmLabel={remove.isPending ? "Removing…" : "Remove"}
          pending={remove.isPending}
          onConfirm={() => {
            if (removing !== null) remove.mutate(removing.name);
          }}
          onCancel={() => setRemoving(null)}
        />
      </ConfirmDeleteDialog>
    </SettingsSection>
  );
}
