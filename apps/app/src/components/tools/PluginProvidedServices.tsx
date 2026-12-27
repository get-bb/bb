import {
  needsProviderChoice,
  type PluginServiceInfo,
} from "@bb/server-contract";
import { ResourceActivitySection } from "@bb/shared-ui/resource-list";
import { Button } from "@bb/shared-ui/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  PluginDetailGlyph,
  PluginDetailRow,
  PluginDetailTable,
} from "@/components/tools/plugin-detail-table";
import { appToast } from "@/components/ui/app-toast";
import { invalidatePluginList } from "@/hooks/cache-owners/plugin-cache-owner";
import {
  useCachedPluginList,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import { pluginServicesQueryKey } from "@/hooks/queries/query-keys";
import { sdk } from "@bb/app-kit/sdk";

export function PluginProvidedServices({ plugin }: { plugin: PluginListItem }) {
  const provides = plugin.context?.provides ?? [];
  const services = useQuery({
    queryKey: pluginServicesQueryKey(),
    queryFn: () => sdk.plugins.listServices(),
    enabled: provides.length > 0,
  }).data?.filter(({ plugins }) => plugins.includes(plugin.id));
  if (!services?.length) return null;
  return (
    <ResourceActivitySection label="Provides to other plugins">
      <PluginDetailTable>
        {services.map((service) => (
          <ProvidedService
            key={service.id}
            service={service}
            pluginId={plugin.id}
          />
        ))}
      </PluginDetailTable>
    </ResourceActivitySection>
  );
}

function ProvidedService({
  service,
  pluginId,
}: {
  service: PluginServiceInfo;
  pluginId: string;
}) {
  const queryClient = useQueryClient();
  const plugins = useCachedPluginList();
  const use = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (choice: string | null) =>
      sdk.plugins.chooseService({ service: service.id, pluginId: choice }),
    onSuccess: () => invalidatePluginList({ queryClient }),
    onError: (error) => {
      appToast.error("Couldn't change the provider", {
        description: error instanceof Error ? error.message : String(error),
      });
    },
  });
  const active = service.active === pluginId;
  const nameOf = (id: string) =>
    plugins?.find((entry) => entry.id === id)?.name ?? id;
  const provider =
    service.active === null || service.active === "core"
      ? service.active && "bb"
      : nameOf(service.active);
  const rivals = service.plugins.filter((id) => id !== pluginId).map(nameOf);
  const undecided = needsProviderChoice(service);
  const chosen = service.selected === pluginId;
  const choice = active
    ? chosen && (service.plugins.length > 1 || service.core)
      ? { label: "Use the default", pluginId: null }
      : null
    : { label: "Use this plugin", pluginId };
  return (
    <PluginDetailRow
      glyph={
        <PluginDetailGlyph
          icon={active ? "CircleCheck" : "Clock"}
          className={active ? "text-success" : "text-muted-foreground"}
          label={
            active ? "In use" : undecided ? "Needs your choice" : "Standby"
          }
        />
      }
      name={service.id}
      mono
      detail={
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {active
              ? "Provided by this plugin"
              : undecided
                ? `Not in use until you choose. Also offered by ${rivals.join(" and ")}`
                : provider === null
                  ? "Nobody provides this now"
                  : `Provided by ${provider}`}
          </span>
          {choice === null ? null : (
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={use.isPending}
              aria-label={`${choice.label} for ${service.id}`}
              onClick={() => use.mutate(choice.pluginId)}
            >
              {choice.label}
            </Button>
          )}
        </span>
      }
    />
  );
}
