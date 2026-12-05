import { useSdk } from "@get-bb/plugin-sdk/app";
import { ResourceCreateButton } from "@bb/shared-ui/resource-list";
import {
  pluginCreateExamples,
  pluginCreateTemplateGroups,
} from "@bb/client-core";

export function PluginCreateButton({
  onCreate,
  onInstallFromSource,
}: {
  onCreate: (prompt?: string) => void;
  onInstallFromSource: () => void;
}) {
  const sdk = useSdk();
  return (
    <ResourceCreateButton
      label="New plugin"
      templates={pluginCreateExamples}
      templateGroups={pluginCreateTemplateGroups}
      compactWhenNarrow
      onCreate={(prompt) => {
        void sdk.system
          .experimental_recordTelemetryEvent({
            name: "plugin_creation_started",
            properties: {},
          })
          .catch(() => undefined);
        onCreate(prompt);
      }}
      menuActions={[
        {
          label: "Install from source",
          icon: "Download",
          onSelect: onInstallFromSource,
        },
      ]}
    />
  );
}
