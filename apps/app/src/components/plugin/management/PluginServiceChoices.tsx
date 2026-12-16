import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ChoiceDropdownSetting,
  type ChoiceDropdownOption,
} from "@bb/shared-ui/settings-choice-dropdown";
import { invalidatePluginList } from "@/hooks/cache-owners/plugin-cache-owner";
import {
  chooseServiceProvider,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import { appToast } from "@/components/ui/app-toast";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";

export function PluginServiceChoices({
  plugins,
}: {
  plugins: readonly PluginListItem[];
}) {
  const queryClient = useQueryClient();
  const change = useMutation({
    meta: { showErrorToast: false },
    mutationFn: ({
      contractId,
      pluginId,
    }: {
      contractId: string;
      pluginId: string;
    }) => chooseServiceProvider(fetch, contractId, pluginId),
    onError: (error, { contractId }) =>
      appToast.error(`Could not switch ${contractId}`, {
        description: pluginAdminErrorMessage(error),
      }),
    onSettled: () => invalidatePluginList({ queryClient }),
  });
  const choices = new Map<
    string,
    { options: ChoiceDropdownOption[]; selected?: ChoiceDropdownOption }
  >();
  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    for (const offer of plugin.context?.offers ?? []) {
      let group = choices.get(offer.id);
      if (!group) {
        group = { options: [] };
        choices.set(offer.id, group);
      }
      const option = {
        key: plugin.id,
        title: plugin.name ?? plugin.id,
        description: `${plugin.id} · ${offer.id} ${offer.version}`,
      };
      group.options.push(option);
      if (offer.selected) group.selected = option;
    }
  }
  return [...choices].map(([id, { options, selected }]) => {
    if (options.length === 1 && selected) return null;
    return (
      <ChoiceDropdownSetting
        key={id}
        label={`Provider for ${id}`}
        description="Switching changes which plugin handles requests. Stored data stays with each plugin."
        triggerAriaLabel={`Choose a provider for ${id}`}
        options={options}
        selected={selected ?? { key: "", title: "Choose provider" }}
        disabled={change.isPending}
        onSelect={(pluginId) => change.mutate({ contractId: id, pluginId })}
      />
    );
  });
}
