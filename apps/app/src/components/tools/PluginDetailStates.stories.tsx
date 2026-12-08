import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ResourceListState,
  ResourceOverflowMenu,
} from "@bb/shared-ui/resource-list";
import { Switch } from "@bb/shared-ui/switch";
import { PluginDetailReleaseControl } from "@/components/plugin/management/PluginUpdatesCard";
import { pluginSourceQueryKey } from "@/hooks/queries/query-keys";
import {
  EMPTY_PLUGIN_UPDATE_STATE,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  PluginDetail,
  PluginDetailBanners,
} from "@/components/tools/PluginDetail";
import {
  makePluginListItem,
  makePluginRegistrationSet,
} from "@/test/fixtures/plugins";

export default {
  title: "Plugins/Detail states",
};

const noop = () => {};

function PluginStoryQueryBoundary({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          refetchOnMount: false,
          refetchOnReconnect: false,
          refetchOnWindowFocus: false,
        },
      },
    });
    for (const pluginId of [
      "github",
      "github-official",
      "github-app-surfaces",
      "github-update-available",
      "github-update-failed",
      "github-compatibility-blocked",
      "enterprise-issue-tracker-synchronization",
    ]) {
      client.setQueryData(pluginSourceQueryKey(pluginId), {
        requested: `npm:@bb-plugins/${pluginId}`,
        resolved: "1.4.0",
        integrity: null,
        registry: "npm",
        engines: { bb: null, bbPluginSdk: null },
        installedAt: new Date(2026, 6, 8).getTime(),
        history: [],
      });
    }
    return client;
  });
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function Story({
  title,
  description,
  renderedLabel = "Rendered page",
  renderedNote = "The real component",
  children,
}: {
  title: string;
  description: string;
  renderedLabel?: string;
  renderedNote?: string;
  children: ReactNode;
}) {
  return (
    <main
      className="mx-auto w-full max-w-[72rem] space-y-4 px-5 py-6"
      style={{ "--story-doc-width": "232px" } as CSSProperties}
    >
      <header>
        <h1 className="text-lg font-semibold text-foreground">{title}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          {description}
        </p>
      </header>
      <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
        <div className="grid grid-cols-[var(--story-doc-width)_minmax(0,1fr)] max-[900px]:hidden">
          <span className="flex flex-col border-r border-border bg-surface-recessed px-4 py-2">
            <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              State
            </span>
            <span className="text-2xs text-subtle-foreground">
              When it happens
            </span>
          </span>
          <span className="flex flex-col px-4 py-2">
            <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              {renderedLabel}
            </span>
            <span className="text-2xs text-subtle-foreground">
              {renderedNote}
            </span>
          </span>
        </div>
        {children}
      </div>
    </main>
  );
}

function State({
  name,
  note,
  children,
}: {
  name: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <section className="grid grid-cols-[var(--story-doc-width)_minmax(0,1fr)] items-start max-[900px]:grid-cols-1">
      <div className="h-full border-r border-border bg-surface-recessed max-[900px]:border-b max-[900px]:border-r-0">
        <div className="sticky top-0 px-4 py-4">
          <h2 className="text-sm font-medium text-foreground">{name}</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {note}
          </p>
        </div>
      </div>
      <div className="min-w-0 px-5 py-5">{children}</div>
    </section>
  );
}

const PLUGIN: PluginListItem = makePluginListItem({
  id: "github",
  source: "npm:@bb-plugins/github",
  rootDir: "/Users/you/.bb/plugins/github",
  version: "1.4.0",
  description: "Browse GitHub issues and pull requests without leaving bb.",
  name: "GitHub",
  icon: "Github",
  sourceDisplay: "npm · @bb-plugins/github",
});

const NEXT_RUN_AT = new Date(2027, 0, 15, 9).getTime();

const STATIC_CAPABILITIES: PluginListItem["capabilities"] = [
  {
    kind: "skill",
    id: "skills",
    label: "skills",
    detail: "Skills bundled with this plugin",
  },
  {
    kind: "theme",
    id: "github.dark",
    label: "GitHub Dark",
    detail: "A dark palette matching github.com",
  },
];

const FULL_PLUGIN: PluginListItem = {
  ...PLUGIN,
  cliCommand: { name: "gh", summary: "Work with GitHub from the terminal" },
  services: [
    { name: "issue-sync", state: "running" },
    { name: "webhook-listener", state: "backoff" },
    { name: "indexer", state: "stopped" },
  ],
  schedules: [
    {
      name: "daily-digest",
      cron: "0 9 * * *",
      nextRunAt: NEXT_RUN_AT,
      lastRunAt: null,
      lastStatus: "ok",
      lastError: null,
    },
    {
      name: "stale-sweep",
      cron: "0 3 * * 0",
      nextRunAt: NEXT_RUN_AT,
      lastRunAt: null,
      lastStatus: "error",
      lastError: "GitHub API rate limit exceeded",
    },
  ],
  capabilities: [
    ...STATIC_CAPABILITIES,
    {
      kind: "agent-tool",
      id: "gh_search",
      label: "gh_search",
      detail: "Search issues and pull requests",
    },
    {
      kind: "thread-integration",
      id: "mention:pr",
      label: "Pull requests",
      detail: "Mentions with #",
    },
  ],
};

const APP_SURFACE_PLUGIN = {
  ...PLUGIN,
  id: "github-app-surfaces",
  app: { hasApp: true, bundle: null },
} satisfies PluginListItem;

const AWKWARD_PLUGIN: PluginListItem = {
  ...FULL_PLUGIN,
  id: "enterprise-issue-tracker-synchronization",
  name: "Enterprise Issue Tracker Synchronization",
  rootDir:
    "/Users/you/.bb/plugins/enterprise-issue-tracker-synchronization/packages/runtime",
  description:
    "Keeps issues, pull requests, review comments, and release checklists synchronized between bb threads and your issue tracker, including bidirectional status mapping, attachment mirroring, and per-project field translation.",
  cliCommand: {
    name: "enterprise-issue-tracker-sync",
    summary:
      "Synchronize issues, pull requests, and release checklists in both directions",
  },
  capabilities: [
    ...FULL_PLUGIN.capabilities,
    {
      kind: "agent-tool",
      id: "enterprise_issue_tracker_bulk_transition",
      label: "enterprise_issue_tracker_bulk_transition",
      detail:
        "Transition many issues at once, respecting per-project workflow rules and required fields",
    },
    {
      kind: "thread-integration",
      id: "mention:release-checklist",
      label: "Release checklists",
      detail: "Mentions with @ and #",
    },
  ],
};

const UPDATE_AVAILABLE_PLUGIN: PluginListItem = {
  ...PLUGIN,
  id: "github-update-available",
  updateState: {
    ...EMPTY_PLUGIN_UPDATE_STATE,
    availableVersion: "1.5.0",
    availableLabel: "1.5.0",
    lastCheckAt: new Date(2026, 6, 20).getTime(),
  },
};

const UPDATE_FAILED_PLUGIN: PluginListItem = {
  ...PLUGIN,
  id: "github-update-failed",
  updateState: {
    ...EMPTY_PLUGIN_UPDATE_STATE,
    availableVersion: "1.5.0",
    availableLabel: "1.5.0",
    lastFailure: {
      version: "1.5.0",
      label: "1.5.0",
      at: new Date(2026, 6, 22).getTime(),
      detail: "The plugin failed to load after the update.",
    },
  },
};

const BUNDLED_PLUGIN: PluginListItem = {
  ...PLUGIN,
  id: "github-bundled",
  source: "builtin:github",
  rootDir: "/managed/plugins/github",
  provenance: "builtin",
  sourceDisplay: "Ships with bb",
  capabilities: STATIC_CAPABILITIES,
};

const COMPATIBILITY_BLOCKED_PLUGIN: PluginListItem = {
  ...PLUGIN,
  id: "github-compatibility-blocked",
  updateState: {
    ...EMPTY_PLUGIN_UPDATE_STATE,
    blockedVersion: "2.0.0",
    blockedLabel: "2.0.0",
    blockedReasons: ["Requires bb 0.20 or newer, and this bb is 0.18."],
  },
};

function FailedReleaseLifecycle() {
  const [plugin, setPlugin] = useState(UPDATE_FAILED_PLUGIN);

  useEffect(() => {
    const originalFetch = globalThis.fetch;
    const lifecycle = new AbortController();
    globalThis.fetch = async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (!url.endsWith(`/plugins/${UPDATE_FAILED_PLUGIN.id}/update`)) {
        return originalFetch.call(globalThis, input, init);
      }

      await new Promise((resolve) => window.setTimeout(resolve, 8_000));
      if (!lifecycle.signal.aborted) {
        setPlugin((current) => ({
          ...current,
          version: "1.5.0",
          updateState: {
            ...EMPTY_PLUGIN_UPDATE_STATE,
            outcome: "current",
            lastCheckAt: Date.now(),
          },
        }));
      }
      return new Response(
        JSON.stringify({
          applied: true,
          from: { version: "1.4.0", display: "1.4.0" },
          to: { version: "1.5.0", display: "1.5.0" },
          outcome: "updated",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    return () => {
      lifecycle.abort();
      globalThis.fetch = originalFetch;
    };
  }, []);

  return <Plugin plugin={plugin} />;
}

function Plugin({
  plugin,
  isLoading = false,
}: {
  plugin: PluginListItem | null;
  isLoading?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      {plugin === null ? null : (
        <div className="-mx-4 md:-mx-5">
          <PluginDetailBanners
            plugin={plugin}
            catalogEntry={null}
            catalogEntries={[]}
            onOpenPlugin={noop}
          />
        </div>
      )}
      <div className="pt-3 md:pt-4">
        <PluginDetail
          isLoading={isLoading}
          plugin={plugin}
          pending={false}
          openSourceDisabled
          onToggle={noop}
          onEdit={noop}
          onOpenSource={noop}
          onDelete={noop}
          catalogEntries={[]}
          onOpenPlugin={noop}
        />
      </div>
    </div>
  );
}

function PluginWithAppSurfaces() {
  useEffect(() => {
    setPluginSlotRegistrations(
      APP_SURFACE_PLUGIN.id,
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "issues",
            title: "Issues",
            icon: "Github",
            path: "issues",
            component: () => null,
          },
        ],
        threadPanelActions: [
          {
            id: "open-pr",
            title: "Open pull request",
            icon: "GitPullRequest",
            component: () => null,
          },
        ],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    return () => removePluginSlotRegistrations(APP_SURFACE_PLUGIN.id);
  }, []);
  return <Plugin plugin={APP_SURFACE_PLUGIN} />;
}

export function PluginDetailStates() {
  return (
    <PluginStoryQueryBoundary>
      <Story
        title="Plugin detail states"
        description="Installed plugin management shows runtime capabilities, settings, services, and schedules when they apply."
      >
        <State
          name="Full"
          note="Capabilities names what the plugin adds. Background services use a conventional Status/Service table; scheduled jobs use a separate table for next-run and failure detail."
        >
          <Plugin plugin={FULL_PLUGIN} />
        </State>

        <State
          name="Minimal"
          note="Nothing user-facing is declared, so Capabilities says so rather than vanishing, and neither activity section renders."
        >
          <Plugin plugin={PLUGIN} />
        </State>

        <State
          name="Disabled"
          note="Manifest-declared skills and themes stay accurate; the live capabilities are deferred honestly."
        >
          <Plugin
            plugin={{
              ...PLUGIN,
              enabled: false,
              status: "disabled",
              capabilities: STATIC_CAPABILITIES,
            }}
          />
        </State>

        <State
          name="Unhealthy"
          note="Runtime health is the primary banner. It explains the user-facing condition and recovery without exposing the service identifier or unrelated cumulative handler failures."
        >
          <Plugin
            plugin={{
              ...FULL_PLUGIN,
              status: "degraded",
              statusDetail: "service issue-sync did not stop",
              handlerStats: {
                count: 12,
                totalMs: 340,
                maxMs: 90,
                errorCount: 3,
              },
            }}
          />
        </State>

        <State
          name="App surfaces"
          note="Surfaces a plugin frontend registers in the browser once it loads. They enrich Capabilities; the manifest alone cannot name them."
        >
          <PluginWithAppSurfaces />
        </State>

        <State
          name="Awkward content"
          note="Long unbroken names, a wordy description, and every capability group at once. Real plugins are messier than fixtures; this is where wrapping and truncation break."
        >
          <Plugin plugin={AWKWARD_PLUGIN} />
        </State>

        <State
          name="BB Official · catalog"
          note="A catalog installation has the same runtime controls as a direct installation."
        >
          <Plugin plugin={CATALOG_PLUGIN} />
        </State>

        <State
          name="BB Official · built-in"
          note="Ships and updates with bb. It can be disabled but not uninstalled separately."
        >
          <Plugin plugin={BUNDLED_PLUGIN} />
        </State>

        <State
          name="Update available"
          note="Identity and path use the standard detail header. Installed date and current version remain passive table facts; the compact Update action sits in the Release section header, separate from activation and ownership."
        >
          <Plugin plugin={UPDATE_AVAILABLE_PLUGIN} />
        </State>

        <State
          name="Update failed"
          note="The current version is still running after rollback. A dedicated Update row explains what was restored; Retry remains the primary Release action above the table."
        >
          <Plugin plugin={UPDATE_FAILED_PLUGIN} />
        </State>

        <State
          name="Compatibility blocked"
          note="A newer release requires a newer bb. A dedicated Update row explains the requirement and preserved version; there is no unavailable action or modal."
        >
          <Plugin plugin={COMPATIBILITY_BLOCKED_PLUGIN} />
        </State>

        <State name="Route loading" note="Before the plugin list resolves.">
          <Plugin plugin={null} isLoading />
        </State>

        <State
          name="Route not found"
          note="No plugin with this id is installed."
        >
          <ResourceListState
            state="empty"
            message="Plugin not found."
            layout="detail"
          />
        </State>

        <State
          name="Route failed"
          note="The list request failed; retry is the only useful action."
        >
          <ResourceListState
            state="error"
            message="Couldn't load plugin."
            layout="detail"
            onRetry={noop}
          />
        </State>
      </Story>
    </PluginStoryQueryBoundary>
  );
}

export function PluginBannerStates() {
  return (
    <PluginStoryQueryBoundary>
      <Story
        title="Plugin health banners"
        description="Each present-tense runtime condition appears in its production position on the real plugin detail page: a full-width banner above the plugin identity and content it affects."
        renderedLabel="Rendered detail page"
        renderedNote="The real health banner above the plugin page"
      >
        <State
          name="Health · Failed"
          note="The plugin runtime or browser interface could not start. The banner gives Reload recovery without exposing the underlying process error."
        >
          <Plugin
            plugin={{
              ...PLUGIN,
              status: "error",
              statusDetail: "worker process exited unexpectedly",
            }}
          />
        </State>

        <State
          name="Health · Degraded"
          note="The plugin still runs while a background service finishes stopping. The banner gives the supported wait-and-reload recovery; service identifiers and cumulative handler failures remain diagnostic data."
        >
          <Plugin
            plugin={{
              ...FULL_PLUGIN,
              status: "degraded",
              statusDetail: "service issue-sync did not stop",
              handlerStats: {
                count: 12,
                totalMs: 340,
                maxMs: 90,
                errorCount: 3,
              },
            }}
          />
        </State>

        <State
          name="Health · Incompatible"
          note="The installed plugin cannot run with this version of bb. The banner directs the user to install a compatible version without repeating the server's raw compatibility string."
        >
          <Plugin
            plugin={{
              ...PLUGIN,
              status: "incompatible",
              statusDetail: "requires bb 0.20 or newer",
            }}
          />
        </State>

        <State
          name="Health · Missing"
          note="The installed entry remains, but its plugin files are missing. The banner gives the source-appropriate remove-and-reinstall resolution."
        >
          <Plugin
            plugin={{
              ...PLUGIN,
              status: "missing",
              statusDetail: "plugin directory was not found",
            }}
          />
        </State>

        <State
          name="Health · Needs configuration"
          note="Required settings are incomplete. Saving Settings reloads the plugin, so the banner adds no duplicate action."
        >
          <Plugin
            plugin={{
              ...PLUGIN,
              status: "needs-configuration",
              statusDetail: "an API token is required",
              hasSettings: true,
            }}
          />
        </State>

        <State
          name="Health · Needs configuration · external"
          note="The required value lives outside the Settings section. The plugin-authored message names it, and Reload becomes the supported action after the user adds it."
        >
          <Plugin
            plugin={{
              ...PLUGIN,
              status: "needs-configuration",
              statusDetail: "Set GITHUB_TOKEN in the server environment.",
              hasSettings: false,
            }}
          />
        </State>
      </Story>
    </PluginStoryQueryBoundary>
  );
}

export function PluginReleaseStates() {
  return (
    <PluginStoryQueryBoundary>
      <Story
        title="Plugin release states"
        description="Release actions stay beside the section label. A dedicated Update row appears only when a release is available, failed, or blocked; successful updates return to the normal release state after a transient confirmation."
        renderedLabel="Rendered detail page"
        renderedNote="The real Release section below plugin identity"
      >
        <State
          name="Release · normal"
          note="No update action or outcome is present. Release contains only the installed date and current version."
        >
          <Plugin plugin={PLUGIN} />
        </State>

        <State
          name="Release · update available"
          note="The Update row names the available version while the optional action stays in the Release section header and opens confirmation before changing anything."
        >
          <Plugin plugin={UPDATE_AVAILABLE_PLUGIN} />
        </State>

        <State
          name="Release · failed / retry / updating / completed"
          note="The Update row explains the rollback while Retry stays beside Release. Click Retry to inspect the real pending action for 8 seconds; success advances Version to 1.5.0, removes the stale Update row, and shows the production completion toast."
        >
          <FailedReleaseLifecycle />
        </State>

        <State
          name="Release · update blocked"
          note="Not a banner and not a failed attempt. The Update row names the bb-version requirement and preserved installed version; there is no unavailable action or dialog to dismiss."
        >
          <Plugin plugin={COMPATIBILITY_BLOCKED_PLUGIN} />
        </State>
      </Story>
    </PluginStoryQueryBoundary>
  );
}

function NoControl({ children }: { children: ReactNode }) {
  return (
    <span className="text-xs italic text-subtle-foreground">{children}</span>
  );
}

function ControlTable({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div>
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="max-w-full overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
          <thead className="bg-surface-recessed/55 text-xs text-muted-foreground">
            <tr>
              <th className="w-48 px-3 py-2 text-left font-medium">State</th>
              <th className="w-64 px-3 py-2 text-left font-medium">
                Rendered control
              </th>
              <th className="px-3 py-2 text-left font-medium">Meaning</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">{children}</tbody>
        </table>
      </div>
    </section>
  );
}

function ControlRow({
  state,
  control,
  meaning,
}: {
  state: string;
  control: ReactNode;
  meaning: ReactNode;
}) {
  return (
    <tr>
      <th className="px-3 py-2.5 text-left align-top text-xs font-medium text-foreground">
        {state}
      </th>
      <td className="px-3 py-2.5 text-left align-top">
        <div className="flex min-h-7 items-start justify-start">{control}</div>
      </td>
      <td className="px-3 py-2.5 text-left align-top text-xs leading-relaxed text-muted-foreground">
        {meaning}
      </td>
    </tr>
  );
}

const CATALOG_PLUGIN = {
  ...PLUGIN,
  id: "github-official",
  provenance: "catalog",
  catalogEntryId: "github",
  publisherLabel: "BB Community",
} satisfies PluginListItem;

const pluginUninstallItems = [
  {
    label: "Uninstall",
    icon: "Trash2" as const,
    tone: "destructive" as const,
    onSelect: noop,
  },
];

const pluginCatalogItems = [
  {
    label: "Uninstall",
    icon: "Trash2" as const,
    tone: "destructive" as const,
    onSelect: noop,
  },
];

const pluginLocalItems = [
  { label: "Edit", icon: "Edit" as const, onSelect: noop },
  { label: "Open source", icon: "ExternalLink" as const, onSelect: noop },
  {
    label: "Remove from bb",
    icon: "Trash2" as const,
    tone: "destructive" as const,
    onSelect: noop,
  },
];

export function ResourceControlStates() {
  return (
    <PluginStoryQueryBoundary>
      <main className="mx-auto w-full max-w-[72rem] space-y-8 px-5 py-6">
        <header>
          <h1 className="text-lg font-semibold text-foreground">
            Resource badge and button states
          </h1>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            The controls used to manage installed plugins, grouped by the
            meaning they carry. Cells are deliberately left-aligned so shape,
            weight, and vocabulary can be compared directly.
          </p>
        </header>

        <ControlTable
          title="Plugin lifecycle and ownership actions"
          description="Runtime controls and destructive ownership actions remain separate."
        >
          <ControlRow
            state="Enabled"
            control={
              <Switch
                checked
                aria-label="Disable example plugin"
                onCheckedChange={noop}
              />
            }
            meaning="The plugin runtime is enabled."
          />
          <ControlRow
            state="Disabled"
            control={
              <Switch
                checked={false}
                aria-label="Enable example plugin"
                onCheckedChange={noop}
              />
            }
            meaning="The plugin remains installed but its runtime is disabled."
          />
          <ControlRow
            state="Lifecycle pending"
            control={
              <Switch
                checked
                disabled
                aria-label="Plugin update pending"
                onCheckedChange={noop}
              />
            }
            meaning="A plugin mutation is in flight, so the lifecycle switch cannot race it."
          />
          <ControlRow
            state="Direct installed actions"
            control={
              <ResourceOverflowMenu
                label="Direct plugin actions"
                items={pluginUninstallItems}
              />
            }
            meaning="Direct installs can be uninstalled."
          />
          <ControlRow
            state="Catalog installed actions"
            control={
              <ResourceOverflowMenu
                label="Catalog plugin actions"
                items={pluginCatalogItems}
              />
            }
            meaning="Official catalog installs are already published, so their ownership menu only offers uninstall."
          />
          <ControlRow
            state="Local actions"
            control={
              <ResourceOverflowMenu
                label="Local plugin actions"
                items={pluginLocalItems}
              />
            }
            meaning="Local sources can be edited, opened, or removed from bb without deleting the source directory."
          />
          <ControlRow
            state="BB Official built-in actions"
            control={<NoControl>No ownership menu</NoControl>}
            meaning="Built-in plugins cannot be uninstalled or source-edited here."
          />
        </ControlTable>

        <ControlTable
          title="Plugin release actions"
          description="Update and Retry are primary Release actions. Their context stays with Version; a blocked update has no unavailable action. The complete flow is demonstrated in Plugin release states."
        >
          <ControlRow
            state="Update available"
            control={
              <PluginDetailReleaseControl plugin={UPDATE_AVAILABLE_PLUGIN} />
            }
            meaning="A compatible release is available; no warning or failure has occurred."
          />
          <ControlRow
            state="Retry update"
            control={
              <PluginDetailReleaseControl plugin={UPDATE_FAILED_PLUGIN} />
            }
            meaning="The last attempt rolled back; the compatible update remains available to retry."
          />
        </ControlTable>
      </main>
    </PluginStoryQueryBoundary>
  );
}
