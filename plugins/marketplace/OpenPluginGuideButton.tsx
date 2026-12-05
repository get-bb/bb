import { UrlLink } from "@get-bb/plugin-sdk/app";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Icon } from "@bb/shared-ui/icon";
import { Button } from "@bb/shared-ui/button";
import { cn } from "@bb/shared-ui/lib/utils";
import { useSdk } from "@get-bb/plugin-sdk/app";
import { toast as appToast } from "sonner";
import { invalidatePluginList } from "./data";
import { searchPluginCatalog } from "./data";
import { isActivePluginInstallJob, usePluginInstallJob } from "./install-jobs";
import { pluginListQueryOptions } from "./data";
import { pluginAdminErrorMessage } from "./plugin-admin-error";
import {
  CatalogInstallDialog,
  type CatalogInstallTarget,
} from "./CatalogInstallDialog";

const PLUGIN_GUIDE_ID = "plugin-api-docs";
const PLUGIN_GUIDE_PATH = `/plugins/${PLUGIN_GUIDE_ID}/plugin-api`;

export function OpenPluginGuideButton() {
  const queryClient = useQueryClient();
  const { plugins: client } = useSdk();
  const guideLink = useRef<HTMLSpanElement>(null);
  const [installTarget, setInstallTarget] =
    useState<CatalogInstallTarget | null>(null);
  const [installJobId, setInstallJobId] = useState<string | null>(null);
  const [succeededJobId, setSucceededJobId] = useState<string | null>(null);
  const installJob = usePluginInstallJob(installJobId);
  if (installJob !== null && !isActivePluginInstallJob(installJob)) {
    setInstallJobId(null);
    if (installJob.state === "succeeded") setSucceededJobId(installJob.id);
  }
  const openGuide = useEffectEvent(() => {
    guideLink.current?.click();
  });
  useEffect(() => {
    if (succeededJobId !== null) openGuide();
  }, [succeededJobId]);
  const open = useMutation({
    meta: { showErrorToast: false },
    mutationFn: async () => {
      const plugins = await queryClient.fetchQuery({
        ...pluginListQueryOptions(client),
        staleTime: 0,
      });
      const guide = plugins.find((plugin) => plugin.id === PLUGIN_GUIDE_ID);
      if (guide === undefined) {
        const catalog = await searchPluginCatalog(client, PLUGIN_GUIDE_ID);
        const entry = catalog.entries.find(
          (candidate) =>
            candidate.pluginId === PLUGIN_GUIDE_ID &&
            candidate.source === `builtin:${PLUGIN_GUIDE_ID}` &&
            candidate.official,
        );
        if (entry === undefined) {
          throw new Error("Plugin Guide is unavailable in the catalog.");
        }
        return entry;
      }
      if (!guide.enabled) {
        await client.enable({ pluginId: PLUGIN_GUIDE_ID });
        await invalidatePluginList({ queryClient });
      }
      return null;
    },
    onError: (error) => {
      appToast.error("Could not open Plugin Guide", {
        description: pluginAdminErrorMessage(error),
      });
    },
  });

  return (
    <>
      <UrlLink hidden href={PLUGIN_GUIDE_PATH}>
        <span ref={guideLink}>Plugin Guide</span>
      </UrlLink>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="shrink-0 gap-1.5 px-0 text-muted-foreground hover:text-foreground"
        disabled={open.isPending}
        aria-busy={open.isPending}
        onClick={() =>
          open.mutate(undefined, {
            onSuccess: (initial) => {
              if (initial === null) guideLink.current?.click();
              else setInstallTarget(initial);
            },
          })
        }
      >
        <Icon
          name={open.isPending ? "Spinner" : "Explore"}
          className={cn("size-4", open.isPending && "animate-spin")}
          aria-hidden
        />
        <span className="underline underline-offset-4">Plugin Guide</span>
      </Button>
      <CatalogInstallDialog
        open={installTarget !== null}
        initial={installTarget}
        onOpenChange={(isOpen) => {
          if (!isOpen) setInstallTarget(null);
        }}
        onInstallStarted={(job) => setInstallJobId(job.id)}
      />
    </>
  );
}
