import { ResourceCreateButton } from "@bb/shared-ui/resource-list";
import {
  pluginCreateExamples,
  pluginCreateTemplateGroups,
} from "@bb/client-core";
import { recordTelemetryEvent } from "@/components/onboarding/onboarding-telemetry";

export function PluginCreateButton({
  onCreate,
  onInstallFromSource,
}: {
  onCreate: (prompt?: string) => void;
  onInstallFromSource: () => void;
}) {
  return (
    <ResourceCreateButton
      templates={pluginCreateExamples}
      templateGroups={pluginCreateTemplateGroups}
      compactWhenNarrow
      label="New plugin"
      menuActions={[
        {
          label: "Install from source",
          icon: "Download",
          onSelect: onInstallFromSource,
        },
      ]}
      onCreate={(prompt) => {
        recordTelemetryEvent({
          name: "plugin_creation_started",
          properties: {},
        });
        onCreate(prompt);
      }}
    />
  );
}
