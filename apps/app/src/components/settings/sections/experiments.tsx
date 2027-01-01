import {
  defaultAppSettings,
  defaultExperiments,
  earlyAdopterExperiments,
  experimentKeys,
  type ExperimentKey,
  type Experiments,
} from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import {
  SettingsSection,
  SettingsWithControl,
} from "@bb/shared-ui/settings-section";
import { Switch } from "@bb/shared-ui/switch";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { useUpdateExperiments } from "@/hooks/mutations/settings-page-mutations";
import { useSystemConfig } from "@/hooks/queries/system-queries";

interface ExperimentsSettingsSectionProps {
  performanceDiagnosticsAvailable: boolean;
  disabled: boolean;
  earlyAdopter: boolean;
  onEarlyAdopterChange: (enabled: boolean) => void;
  experiments: Experiments;
  onExperimentChange: (key: ExperimentKey, enabled: boolean) => void;
}

const EXPERIMENT_DEFINITIONS: Record<
  ExperimentKey,
  { label: string; description: string }
> = {
  compactExpiredCache: {
    label: "Compact before resuming expired sessions",
    description:
      "When an idle thread holds at least 100k tokens and its prompt cache has expired, the composer offers to compact before your next send. Works with supported providers (e.g. Claude Code, Pi).",
  },
  performanceDiagnostics: {
    label: "Server performance diagnostics",
    description:
      "Collect CPU profiles and detailed performance logs while the server was launched with --perf-diagnostics. Turning this off stops collection; saved profiles remain.",
  },
  pluginUpdates: {
    label: "Plugin updates",
    description:
      "List plugins with updates on the Updates page, update them one by one or all at once, and count them in the sidebar updates badge.",
  },
  serverRoutes: {
    label: "Multiple server routes and device sign-in",
    description:
      "Machines learn every route in Settings → Machines (such as bb connect, Tailscale, the local network or your own address) and connect over the highest one in your order that answers. Adds Settings → Devices, where you sign in other browsers, phones and computers and can require sign-in, which the Local network route needs. Turning this off also turns off Require sign-in.",
  },
  inlineVisEmbedAssets: {
    label: "Show images in remote inline visualizations",
    description:
      "Inline visualizations of HTML files carry the images, stylesheets, scripts and media they reference, so those load when you use bb through bb connect. A page with many or large files takes longer to appear.",
  },
  replyToThreads: {
    label: "Reply to several threads",
    description:
      "Select threads in the sidebar and choose Reply to N threads to send one follow-up to all of them from a single composer. Threads that are working queue it or take it now, following your follow-up setting.",
  },
  bbHarness: {
    label: "bb harness",
    description:
      "An agent that runs inside the bb server and reaches your machines through its tools, so a thread needs no project and no machine to start. Adds bb harness to the model picker; sign in to a model provider under Settings → Plugins → bb harness. While this is off, bb harness threads can be read but not continued.",
  },
  dots: {
    label: "Dots",
    description:
      "Connect your ChatGPT Dots in Settings → Plugins → Dots. Each Dot you add syncs its conversation into a personal thread. Turning this off stops sync and keeps existing threads.",
  },
  grokBot: {
    label: "Grok Bot",
    description:
      "Connect your Grok Bot account in Settings → Plugins → Grok Bot. Each bot you add syncs its conversation into a personal thread. Turning this off stops sync and keeps existing threads.",
  },
  bots: {
    label: "Bots",
    description:
      "Add Bot to the model picker for threads with memory, goals, and scheduled check-ins. Share a Bot like any other thread. Requires bb harness. Turning this off stops new check-ins and keeps existing threads and settings.",
  },
  storedTimeline: {
    label: "Faster timelines",
    description:
      "Keep each thread's timeline ready to show instead of rebuilding it from the thread's history, so long threads open and update faster. bb checks each kept timeline against a rebuilt one and goes back to rebuilding if they differ.",
  },
  sidebarPagination: {
    label: "Sidebar pagination",
    description:
      "Load the Custom thread list in pages on desktop and mobile when using default sorting and grouping. Pinned threads are always shown.",
  },
  connectWebSockets: {
    label: "Connect WebSockets",
    description:
      "Use WebSockets for plugin calls from your browser and apps, and for machine event batches, on this bb through bb connect. Unsupported clients and requests keep using HTTP. Turn off to switch back.",
  },
  serverMove: {
    label: "Server move",
    description:
      "Move the bb server to another machine from Settings → Machines, and export or import server data with bb server.",
  },
  sharing: {
    label: "Sharing with other people",
    description:
      "Invite people to this bb and choose what each of them can see and do: a thread, a project or everything. Needs Require sign-in. While this is off, only you can use this bb; the people and what you gave them are kept for when you turn it on again.",
  },
};

export function visibleExperimentKeys(
  performanceDiagnosticsAvailable: boolean,
): ExperimentKey[] {
  return experimentKeys.filter(
    (experimentKey) =>
      experimentKey !== "performanceDiagnostics" ||
      performanceDiagnosticsAvailable,
  );
}

const EARLY_ADOPTER_LABEL = "Early adopter";

export function ExperimentsSettingsSection({
  performanceDiagnosticsAvailable,
  disabled,
  earlyAdopter,
  onEarlyAdopterChange,
  experiments,
  onExperimentChange,
}: ExperimentsSettingsSectionProps) {
  return (
    <>
      <SettingsSection
        banner={
          <section
            data-settings-anchor={EARLY_ADOPTER_LABEL}
            aria-label={EARLY_ADOPTER_LABEL}
            className="flex scroll-mt-4 items-start gap-3 rounded-lg border border-border bg-accent px-4 py-3.5"
          >
            <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background">
              <Icon
                name="Beaker"
                className="size-4 text-foreground"
                aria-hidden
              />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-foreground">
                Become an early adopter
              </h3>
              <p className="mt-0.5 text-xs leading-snug text-subtle-foreground">
                Get new experiments turned on by default sooner and help us try
                out features before they reach everyone. Turn this off anytime;
                experiments you switch yourself keep your choice.
              </p>
            </div>
            <Switch
              checked={earlyAdopter}
              disabled={disabled}
              onCheckedChange={onEarlyAdopterChange}
              aria-label={EARLY_ADOPTER_LABEL}
            />
          </section>
        }
      >
        <div className="space-y-5">
          {visibleExperimentKeys(performanceDiagnosticsAvailable).map(
            (experimentKey) => {
              const definition = EXPERIMENT_DEFINITIONS[experimentKey];
              return (
                <SettingsWithControl
                  key={experimentKey}
                  label={definition.label}
                  labelBadge={
                    earlyAdopterExperiments[experimentKey]
                      ? EARLY_ADOPTER_LABEL
                      : undefined
                  }
                  description={definition.description}
                >
                  <Switch
                    checked={experiments[experimentKey]}
                    disabled={disabled}
                    onCheckedChange={(enabled) =>
                      onExperimentChange(experimentKey, enabled)
                    }
                    aria-label={definition.label}
                  />
                </SettingsWithControl>
              );
            },
          )}
        </div>
      </SettingsSection>
    </>
  );
}

export function ExperimentsSettings() {
  const systemConfigQuery = useSystemConfig();
  const generalSettings =
    systemConfigQuery.data?.generalSettings ?? defaultAppSettings;
  const experiments = systemConfigQuery.data?.experiments ?? defaultExperiments;
  const updateGeneralSettingsMutation = useUpdateGeneralSettings();
  const updateExperimentsMutation = useUpdateExperiments();
  return (
    <ExperimentsSettingsSection
      disabled={systemConfigQuery.data === undefined}
      earlyAdopter={generalSettings.earlyAdopter}
      onEarlyAdopterChange={(enabled) =>
        updateGeneralSettingsMutation.mutate({ earlyAdopter: enabled })
      }
      experiments={experiments}
      performanceDiagnosticsAvailable={
        systemConfigQuery.data?.performanceDiagnosticsAvailable ?? false
      }
      onExperimentChange={(key, enabled) =>
        updateExperimentsMutation.mutate({ [key]: enabled })
      }
    />
  );
}
