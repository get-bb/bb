import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  experimental_Icon as Icon,
  useBbNavigate,
  useRealtime,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@/components/ui/confirm-delete-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SettingsList,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  audienceOf,
  availableIn,
  planAudience,
  sameAudience,
} from "./access-text.js";
import type { Audience, AudiencePlan, ProjectName } from "./access-text.js";
import { Avatar } from "./avatar.js";
import {
  AddCommand,
  CommandOutput,
  CommandRows,
  launchStatus,
} from "./command-settings.js";
import { commandLine } from "./stdio/spec.js";
import { ImportHeaders } from "./import/headers.js";
import { ImportTab } from "./import/tab.js";
import { ProjectAccessView } from "./project-access.js";
import type { rpcContract } from "./server.js";
import { ActivityTab, LogsTab } from "./activity-tab.js";
import {
  addressLabel,
  credentialsRefusedText,
  nameFromAddress,
  signInEndedText,
  signInEvent,
} from "./settings-text.js";
import { MachineSignIn } from "./machine-sign-in.js";
import { OrganizationSignIn } from "./organization-settings.js";
import {
  ServerCardPreview,
  cardNameWarning,
  useServerCardPreview,
} from "./server-card-view.js";
import { BrowseRegistry, type Prefill } from "./registry-browse.js";
import { SignInRow } from "./sign-in-row.js";
import { SkillsTab } from "./skills-tab.js";
import { ToolsTab } from "./tools-tab.js";
import type { ThreadOn } from "./thread-reach.js";
import { ACTIVITY_CHANNEL } from "./activity-text.js";
import { usageLine } from "./usage-text.js";
import { ExposureRow, UsageSection, useUsage } from "./usage-view.js";
import { WhoCanUse } from "./who-can-use.js";

type Contract = typeof rpcContract;
type Connection = StandardSchemaV1InferOutput<
  Contract["connections.list"]["output"]
>["connections"][number];
type Probe = StandardSchemaV1InferOutput<
  Contract["connections.test"]["output"]
>;
type ToolList = StandardSchemaV1InferOutput<Contract["tools.list"]["output"]>;
type ToolReview = NonNullable<
  StandardSchemaV1InferOutput<
    Contract["connections.list"]["output"]
  >["toolReview"]
>;
type ReviewState = { reviewing: boolean; pending: number };
const REVIEWING: ReviewState = { reviewing: true, pending: 0 };

let requestedConnection: string | null = null;

export function openConnectionTools(connectionId: string): void {
  requestedConnection = connectionId;
}

function takeRequestedConnection(): View {
  const id = requestedConnection;
  requestedConnection = null;
  return id === null
    ? { kind: "list" }
    : { kind: "connection", id, tab: "tools" };
}

function changesLabel(pending: number): string {
  return pending === 1
    ? "Review 1 tool change"
    : `Review ${pending} tool changes`;
}

type View =
  | { kind: "list" }
  | {
      kind: "add";
      tab: "remote" | "command" | "import" | "browse";
      homeProjectId: string | null;
      prefill?: Prefill & { pick: number };
    }
  | { kind: "connection"; id: string; tab?: string }
  | { kind: "projects"; projectId: string | null };

type Rpc = ReturnType<typeof useRpc<Contract>>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function applyOverrides(
  rpc: Rpc,
  connectionId: string,
  overrides: AudiencePlan["overrides"],
): Promise<Connection | null> {
  let last: Connection | null = null;
  for (const { projectId, override } of overrides) {
    last = (
      await rpc.call("access.setProject", {
        projectId,
        connection: connectionId,
        override,
      })
    ).connection;
  }
  return last;
}

function Status({
  probe,
  imported,
  id,
  connection,
}: {
  probe: Probe | undefined;
  imported: boolean;
  id?: string;
  connection?: Connection;
}) {
  const launch =
    connection?.launch == null ? null : launchStatus(connection, probe);
  const [tone, text] =
    launch !== null
      ? ([launch.tone, launch.text] as const)
      : (connection?.machine?.refusedAt ?? null) !== null
        ? (["bg-destructive", "Credentials refused"] as const)
        : connection?.needsSignIn === true
          ? (["bg-warning", "Needs sign-in"] as const)
          : connection?.machine != null &&
              !connection.machine.hasToken &&
              probe !== undefined &&
              !probe.ok
            ? (["bg-warning", "No token yet"] as const)
            : probe === undefined
              ? ([
                  "bg-muted-foreground/40",
                  imported ? "Not tested" : "Checking…",
                ] as const)
              : probe.ok
                ? (["bg-success", "Connected"] as const)
                : probe.reason === "needs_sign_in"
                  ? (["bg-warning", "Needs sign-in"] as const)
                  : (["bg-warning", "Can't reach"] as const);
  return (
    <span
      id={id}
      className="flex items-center gap-2 whitespace-nowrap text-sm text-foreground"
    >
      <span aria-hidden className={`size-1.5 rounded-full ${tone}`} />
      {text}
    </span>
  );
}

function subtitleOf(connection: Connection): string {
  return connection.command === null
    ? addressLabel(connection.url)
    : commandLine(connection.command);
}

function probeDetail(probe: Probe | undefined): string {
  if (probe === undefined) return "Checking the server…";
  if (!probe.ok) {
    return probe.reason === "needs_sign_in"
      ? "The server asks you to sign in."
      : probe.error;
  }
  const tools = probe.toolCount === 1 ? "1 tool" : `${probe.toolCount} tools`;
  return `${probe.serverName} ${probe.serverVersion} · protocol ${probe.protocolVersion} · ${tools}`;
}

function AddConnection({
  projects,
  homeProjectId,
  initial,
  onCancel,
  onAdded,
}: {
  projects: readonly ProjectName[];
  homeProjectId: string | null;
  initial?: Prefill;
  onCancel(): void;
  onAdded(connection: Connection, probe: Probe, warning: string | null): void;
}) {
  const rpc = useRpc<Contract>();
  const homeProject =
    homeProjectId === null
      ? null
      : (projects.find((project) => project.id === homeProjectId) ?? {
          id: homeProjectId,
          name: "this project",
        });
  const [audience, setAudience] = useState<Audience>(
    homeProject === null
      ? { kind: "all" }
      : { kind: "project", projectId: homeProject.id },
  );
  const [url, setUrl] = useState(initial?.url ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [withHeader, setWithHeader] = useState(
    (initial?.headerName ?? null) !== null,
  );
  const [headerName, setHeaderName] = useState(
    initial?.headerName ?? "Authorization",
  );
  const [headerValue, setHeaderValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const card = useServerCardPreview(url === initial?.url ? "" : url);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const plan = planAudience(
        { enabled: true, homeProjectId: null, projects: [] },
        audience,
      );
      const added = await rpc.call("connections.add", {
        url: url.trim(),
        name: name.trim() === "" ? nameFromAddress(url) : name.trim(),
        ...(withHeader && headerValue !== ""
          ? { headers: { [headerName.trim()]: headerValue } }
          : {}),
        ...(plan.update === null ? {} : plan.update),
      });
      let warning: string | null = added.probe.ok
        ? cardNameWarning(added.probe.serverName, card.preview)
        : null;
      let connection = added.connection;
      try {
        connection =
          (await applyOverrides(rpc, connection.id, plan.overrides)) ??
          connection;
      } catch (overrideError) {
        warning = [errorMessage(overrideError), warning]
          .filter((part) => part !== null)
          .join(" ");
      }
      onAdded(connection, added.probe, warning);
    } catch (addError) {
      setError(errorMessage(addError));
      setBusy(false);
    }
  };

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="mcp-connection-url">Server address</Label>
        <Input
          id="mcp-connection-url"
          type="url"
          required
          autoFocus
          spellCheck={false}
          autoCapitalize="none"
          placeholder="https://mcp.example.com/mcp"
          className="font-mono"
          value={url}
          disabled={busy}
          onChange={(event) => setUrl(event.target.value)}
          onBlur={card.settle}
        />
        <p className="text-xs text-muted-foreground">
          {initial === undefined
            ? "bb checks the address when you add it."
            : `From ${initial.from}. Nothing is added until you press Add.`}
        </p>
        {card.preview === null ? null : (
          <ServerCardPreview preview={card.preview} />
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="mcp-connection-name">Name</Label>
        <Input
          id="mcp-connection-name"
          maxLength={80}
          placeholder={nameFromAddress(url) || "Name"}
          value={name}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <Collapsible open={withHeader} onOpenChange={setWithHeader}>
        <CollapsibleTrigger className="flex items-center gap-1.5 text-sm text-foreground">
          <Icon
            name={withHeader ? "ChevronDown" : "ChevronRight"}
            className="size-3.5 text-muted-foreground"
          />
          Use an API key or header
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 space-y-2">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="mcp-connection-header">Header</Label>
              <Input
                id="mcp-connection-header"
                spellCheck={false}
                className="font-mono"
                value={headerName}
                disabled={busy}
                onChange={(event) => setHeaderName(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mcp-connection-header-value">Value</Label>
              <div className="relative">
                <Input
                  id="mcp-connection-header-value"
                  type={revealed ? "text" : "password"}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Bearer …"
                  className="pr-10 font-mono"
                  value={headerValue}
                  disabled={busy}
                  onChange={(event) => setHeaderValue(event.target.value)}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="absolute right-1 top-1/2 size-7 -translate-y-1/2 text-muted-foreground"
                  aria-label={revealed ? "Hide value" : "Show value"}
                  aria-pressed={revealed}
                  onClick={() => setRevealed((current) => !current)}
                >
                  <Icon name={revealed ? "EyeOff" : "Eye"} className="size-4" />
                </Button>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Sealed on this bb server. Never shown again and never sent to an
            agent.
          </p>
        </CollapsibleContent>
      </Collapsible>
      <fieldset className="space-y-2.5">
        <legend className="mb-2.5 text-sm font-medium text-foreground">
          Who can use it
        </legend>
        <WhoCanUse
          id="mcp-add-audience"
          value={audience}
          onChange={setAudience}
          projects={projects}
          homeProject={homeProject}
          disabled={busy}
        />
      </fieldset>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={
            busy ||
            url.trim() === "" ||
            (audience.kind === "some" && audience.projectIds.length === 0)
          }
        >
          {busy ? "Adding…" : "Add connection"}
        </Button>
      </div>
    </form>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)_auto] items-center gap-3 border-b border-border py-3 text-sm last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function WhoCanUseRow({
  connection,
  projects,
  threads,
  onChanged,
}: {
  connection: Connection;
  projects: readonly ProjectName[];
  threads: readonly ThreadOn[];
  onChanged(connection: Connection): void;
}) {
  const rpc = useRpc<Contract>();
  const navigate = useBbNavigate();
  const current = audienceOf(connection);
  const [changing, setChanging] = useState(false);
  const [audience, setAudience] = useState<Audience>(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const homeProject =
    connection.homeProjectId === null
      ? null
      : (projects.find(
          (project) => project.id === connection.homeProjectId,
        ) ?? {
          id: connection.homeProjectId,
          name: "its project",
        });

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const plan = planAudience(connection, audience);
      if (plan.update !== null) {
        const updated = await rpc.call("connections.update", {
          connection: connection.id,
          update: plan.update,
        });
        onChanged(updated.connection);
      }
      const last = await applyOverrides(rpc, connection.id, plan.overrides);
      if (last !== null) onChanged(last);
      setChanging(false);
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Detail label="Who can use it">
        <div className="min-w-0 break-words text-foreground">
          {availableIn(connection, projects, threads.length)}
          {threads.length === 0 ? null : (
            <ul
              aria-label={`Threads where ${connection.name} is on`}
              className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs"
            >
              {threads.map((thread) => (
                <li key={thread.id} className="min-w-0 max-w-full">
                  <a
                    href={navigate.experimental_threadHref(thread.id)}
                    className="block truncate text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground"
                  >
                    {thread.title}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          aria-expanded={changing}
          onClick={() => {
            setAudience(current);
            setError(null);
            setChanging((open) => !open);
          }}
        >
          {changing ? "Cancel" : "Change"}
        </Button>
      </Detail>
      {changing ? (
        <form
          aria-label={`Who can use ${connection.name}`}
          className="flex flex-col gap-3 border-b border-border py-3 pl-[9.75rem]"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <WhoCanUse
            id="mcp-audience"
            value={audience}
            onChange={setAudience}
            projects={projects}
            homeProject={homeProject}
            disabled={busy}
          />
          {error === null ? null : (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
          <div>
            <Button
              type="submit"
              size="sm"
              disabled={
                busy ||
                sameAudience(audience, current) ||
                (audience.kind === "some" && audience.projectIds.length === 0)
              }
            >
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      ) : null}
    </>
  );
}

function ToolReviewRow({
  connection,
  review,
}: {
  connection: Connection;
  review: ReviewState;
}) {
  const rpc = useRpc<Contract>();
  const [reviewing, setReviewing] = useState(review.reviewing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (on: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    setReviewing(on);
    try {
      const result = await rpc.call("connections.setToolReview", {
        connection: connection.id,
        reviewing: on,
      });
      setReviewing(result.reviewing);
    } catch (switchError) {
      setReviewing(!on);
      setError(errorMessage(switchError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border-b border-border py-3 text-sm last:border-b-0">
      <div className="grid grid-cols-[9rem_minmax(0,1fr)_auto] items-start gap-3 max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-y-1">
        <span className="text-muted-foreground max-sm:col-span-2">
          Review tool changes
        </span>
        <p
          id={`mcp-tool-review-${connection.id}`}
          className="min-w-0 text-xs text-muted-foreground"
        >
          {reviewing
            ? "On. When the server adds a tool or changes one, bb hides it from agents until you approve it in Tools."
            : "Off. Agents get every tool the server adds or changes at once."}{" "}
          Turn this off only for a server you control: a changed description can
          give agents instructions you never saw.
        </p>
        <Switch
          aria-label="Review tool changes"
          aria-describedby={`mcp-tool-review-${connection.id}`}
          checked={reviewing}
          disabled={busy}
          onCheckedChange={(on) => void change(on)}
        />
      </div>
      {error === null ? null : (
        <p className="mt-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function ConnectionPage({
  connection,
  probe,
  projects,
  threads,
  warning,
  review,
  initialTab,
  onBack,
  onChanged,
  onRemoved,
  onTest,
  onSignInChanged,
}: {
  connection: Connection;
  probe: Probe | undefined;
  projects: readonly ProjectName[];
  threads: readonly ThreadOn[];
  warning: string | null;
  review: ReviewState;
  initialTab: string;
  onBack(): void;
  onChanged(connection: Connection): void;
  onRemoved(): void;
  onTest(): Promise<void>;
  onSignInChanged(): void;
}) {
  const rpc = useRpc<Contract>();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(warning);
  const [confirming, setConfirming] = useState(false);
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    listing: ToolList;
  } | null>(null);
  const toolsKey = `${connection.id}:${revision}:${probe === undefined ? "" : JSON.stringify(probe)}`;
  const tools = loaded?.listing ?? null;
  const [advanced, setAdvanced] = useState(false);
  const [tab, setTab] = useState(initialTab);
  const listsTools = connection.command === null || tab === "tools";
  const [replacing, setReplacing] = useState(false);
  const [headerName, setHeaderName] = useState("Authorization");
  const [headerValue, setHeaderValue] = useState("");
  const usage = useUsage(connection.id);

  useRealtime("access", () => setRevision((current) => current + 1));

  const run = async (key: string, work: () => Promise<void>): Promise<void> => {
    setBusy(key);
    setError(null);
    try {
      await work();
    } catch (workError) {
      setError(errorMessage(workError));
    } finally {
      setBusy(null);
    }
  };
  const update = (
    key: string,
    change: { headers?: Record<string, string> },
  ): Promise<void> =>
    run(key, async () => {
      const result = await rpc.call("connections.update", {
        connection: connection.id,
        update: change,
      });
      onChanged(result.connection);
    });

  useEffect(() => {
    if (!listsTools) return;
    let active = true;
    rpc
      .call("tools.list", { connection: connection.id })
      .then((listing) => {
        if (active) setLoaded({ key: toolsKey, listing });
      })
      .catch((listError: unknown) => {
        if (active) {
          setLoaded({
            key: toolsKey,
            listing: {
              tools: [],
              failed: [
                { connection: connection.slug, error: errorMessage(listError) },
              ],
            },
          });
        }
      });
    return () => {
      active = false;
    };
  }, [rpc, connection.id, connection.slug, toolsKey, listsTools]);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 text-muted-foreground"
          onClick={onBack}
        >
          <Icon name="ArrowLeft" className="size-3.5" />
          Connections
        </Button>
      </div>
      <div className="flex items-center gap-3">
        <Avatar name={connection.name} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-semibold text-foreground">
            {connection.name}
          </h3>
          <p className="truncate font-mono text-xs text-muted-foreground">
            {subtitleOf(connection)}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() => void run("test", onTest)}
        >
          {busy === "test" ? "Testing…" : "Test"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() => setConfirming(true)}
        >
          Remove
        </Button>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="max-w-full overflow-x-auto">
          <TabsList className="w-max">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="tools">
              Tools
              {review.pending === 0 ? null : (
                <span
                  aria-label={changesLabel(review.pending)}
                  className="ml-1.5 rounded-full bg-warning/25 px-1.5 text-xs text-warning-text"
                >
                  {review.pending}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="skills">Skills</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
            <TabsTrigger value="logs">Logs</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="overview">
          <div>
            <Detail label="Status">
              <div className="min-w-0">
                <Status
                  probe={probe}
                  imported={connection.importedFrom !== null}
                  connection={connection}
                />
                <p className="mt-0.5 break-words text-xs text-muted-foreground">
                  {connection.launch !== null
                    ? launchStatus(connection, probe).detail
                    : connection.importedFrom !== null && probe === undefined
                      ? "Use Test to check this server."
                      : connection.machine?.refusedAt != null
                        ? credentialsRefusedText(connection.machine.refusedAt)
                        : connection.needsSignIn
                          ? connection.signInEndedAt === null
                            ? "The server asks you to sign in."
                            : signInEndedText(connection.signInEndedAt)
                          : probeDetail(probe)}
                </p>
              </div>
              <span />
            </Detail>
            <WhoCanUseRow
              key={connection.id}
              connection={connection}
              projects={projects}
              threads={threads}
              onChanged={onChanged}
            />
            {connection.command === null ? (
              <>
                <SignInRow
                  connection={connection}
                  needsSignIn={
                    connection.needsSignIn ||
                    (probe?.ok === false && probe.reason === "needs_sign_in")
                  }
                  onChanged={onSignInChanged}
                />
                <MachineSignIn
                  connection={connection}
                  offered={
                    connection.signIn === null &&
                    (connection.needsSignIn ||
                      (probe?.ok === false && probe.reason === "needs_sign_in"))
                  }
                  onChanged={onSignInChanged}
                />
                {connection.importedFrom === null ? null : (
                  <ImportHeaders
                    connection={connection}
                    onChanged={onChanged}
                  />
                )}
              </>
            ) : (
              <CommandRows connection={connection} onChanged={onChanged} />
            )}
          </div>
          <UsageSection
            reply={usage.reply}
            onApply={(exposure) => void usage.setExposure(exposure)}
            onDismiss={(exposure) => void usage.dismiss(exposure)}
          />
          <Collapsible
            open={advanced}
            onOpenChange={setAdvanced}
            className="mt-3"
          >
            <CollapsibleTrigger className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
              <Icon
                name={advanced ? "ChevronDown" : "ChevronRight"}
                className="size-3.5"
              />
              Advanced
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-1">
              <ExposureRow
                reply={usage.reply}
                error={usage.error}
                onChange={(exposure) => void usage.setExposure(exposure)}
              />
              {connection.command !== null ? null : (
                <Detail label="Request headers">
                  <span className="min-w-0 break-words font-mono text-xs text-foreground">
                    {connection.headerNames.length === 0
                      ? "None"
                      : connection.headerNames.join(", ")}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => setReplacing((current) => !current)}
                  >
                    {replacing ? "Cancel" : "Replace"}
                  </Button>
                </Detail>
              )}
              {replacing && connection.command === null ? (
                <form
                  className="flex flex-col gap-2 border-b border-border py-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void update("headers", {
                      headers:
                        headerValue === ""
                          ? {}
                          : { [headerName.trim()]: headerValue },
                    }).then(() => {
                      setReplacing(false);
                      setHeaderValue("");
                    });
                  }}
                >
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-end gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="mcp-replace-header">Header</Label>
                      <Input
                        id="mcp-replace-header"
                        spellCheck={false}
                        className="font-mono"
                        value={headerName}
                        onChange={(event) => setHeaderName(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="mcp-replace-header-value">Value</Label>
                      <Input
                        id="mcp-replace-header-value"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        className="font-mono"
                        value={headerValue}
                        onChange={(event) => setHeaderValue(event.target.value)}
                      />
                    </div>
                    <Button type="submit" size="sm" disabled={busy !== null}>
                      Save
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    This replaces every stored header. Leave the value empty to
                    send none.
                  </p>
                </form>
              ) : null}
              <Detail label="Short name">
                <span className="min-w-0 text-xs text-muted-foreground">
                  <span className="font-mono text-foreground">
                    {connection.slug}
                  </span>{" "}
                  · the start of every tool name, as in{" "}
                  <span className="font-mono">{connection.slug}__tool</span>
                </span>
                <span />
              </Detail>
              <ToolReviewRow
                key={String(review.reviewing)}
                connection={connection}
                review={review}
              />
            </CollapsibleContent>
          </Collapsible>
        </TabsContent>
        <TabsContent value="tools">
          <ToolsTab
            connectionId={connection.id}
            connectionName={connection.name}
            onReviewed={() => setRevision((current) => current + 1)}
            listing={tools}
            onSwitched={(tool, enabled) =>
              setLoaded((current) =>
                current === null
                  ? null
                  : {
                      ...current,
                      listing: {
                        ...current.listing,
                        tools: current.listing.tools.map((candidate) =>
                          candidate.tool === tool
                            ? { ...candidate, enabled }
                            : candidate,
                        ),
                      },
                    },
              )
            }
          />
        </TabsContent>
        <TabsContent value="skills">
          <SkillsTab connectionId={connection.id} />
        </TabsContent>
        <TabsContent value="activity">
          <ActivityTab connectionId={connection.id} />
        </TabsContent>
        <TabsContent value="logs">
          <LogsTab connectionId={connection.id}>
            {connection.command === null ? null : (
              <CommandOutput connection={connection} />
            )}
          </LogsTab>
        </TabsContent>
      </Tabs>

      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}

      <ConfirmDeleteDialog open={confirming} onOpenChange={setConfirming}>
        <ConfirmDeleteDialogContent
          title={`Remove ${connection.name}?`}
          description={
            connection.command === null
              ? "Agents lose its tools at once. Its stored headers are deleted."
              : "Agents lose its tools at once. bb stops it, deletes its approval and its environment values."
          }
          confirmLabel="Remove"
          pending={busy === "remove"}
          onCancel={() => setConfirming(false)}
          onConfirm={() =>
            void run("remove", async () => {
              await rpc.call("connections.remove", {
                connection: connection.id,
              });
              setConfirming(false);
              onRemoved();
            })
          }
        />
      </ConfirmDeleteDialog>
    </div>
  );
}

const ROW_COLUMNS =
  "grid-cols-[2rem_minmax(0,1fr)_1rem] items-center gap-x-3 gap-y-1 @min-[34rem]/connections:grid-cols-[2rem_minmax(0,1fr)_8.5rem_10rem_1rem]";

function ConnectionRow({
  connection,
  probe,
  projects,
  threads,
  pending,
  usage,
  onOpen,
}: {
  connection: Connection;
  probe: Probe | undefined;
  projects: readonly ProjectName[];
  threads: readonly ThreadOn[];
  pending: number;
  usage: string | null;
  onOpen(): void;
}) {
  const statusId = `mcp-row-status-${connection.id}`;
  const whereId = `mcp-row-where-${connection.id}`;
  const reviewId = `mcp-row-review-${connection.id}`;
  return (
    <li>
      <button
        type="button"
        aria-label={`Open ${connection.name}`}
        aria-describedby={`${statusId} ${whereId}${pending === 0 ? "" : ` ${reviewId}`}`}
        className={`grid ${ROW_COLUMNS} w-full px-4 py-3 text-left outline-none hover:bg-state-hover focus-visible:bg-state-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
        onClick={onOpen}
      >
        <span className="row-span-2 @min-[34rem]/connections:row-span-1">
          <Avatar name={connection.name} />
        </span>
        <span className="col-start-2 min-w-0">
          <span className="block truncate text-sm font-medium text-foreground">
            {connection.name}
          </span>
          <span className="block truncate font-mono text-xs text-muted-foreground">
            {subtitleOf(connection)}
          </span>
          {pending === 0 ? null : (
            <span
              id={reviewId}
              className="mt-0.5 flex items-center gap-1 text-xs font-medium text-warning-text"
            >
              <Icon name="AlertTriangle" className="size-3" aria-hidden />
              {changesLabel(pending)}
            </span>
          )}
          {usage === null ? null : (
            <span className="block truncate text-xs text-muted-foreground">
              {usage}
            </span>
          )}
        </span>
        <span className="col-start-2 flex flex-wrap items-center gap-x-3 @min-[34rem]/connections:contents">
          <Status
            probe={probe}
            imported={connection.importedFrom !== null}
            id={statusId}
            connection={connection}
          />
          <span
            id={whereId}
            className="min-w-0 truncate text-sm text-foreground"
            title={
              threads.length === 0
                ? undefined
                : threads.map((thread) => thread.title).join("\n")
            }
          >
            {availableIn(connection, projects, threads.length)}
          </span>
        </span>
        <Icon
          name="ChevronRight"
          className="col-start-3 row-span-2 row-start-1 size-4 text-muted-foreground @min-[34rem]/connections:col-start-5 @min-[34rem]/connections:row-span-1"
          aria-hidden
        />
      </button>
    </li>
  );
}

export function ConnectionsSettings() {
  const rpc = useRpc<Contract>();
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [projects, setProjects] = useState<ProjectName[]>([]);
  const [threadsOn, setThreadsOn] = useState<
    Record<string, readonly ThreadOn[]>
  >({});
  const [probes, setProbes] = useState<Record<string, Probe>>({});
  const [view, setView] = useState<View>(takeRequestedConnection);
  const [toolReview, setToolReview] = useState<ToolReview>({});
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(true);
  const [importBusy, setImportBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const test = useCallback(
    async (connection: Connection): Promise<void> => {
      setProbes(({ [connection.id]: _dropped, ...rest }) => rest);
      let probe: Probe;
      try {
        probe = await rpc.call("connections.test", {
          connection: connection.id,
        });
      } catch (testError) {
        probe = {
          ok: false,
          reason: "unreachable",
          error: errorMessage(testError),
        };
      }
      if (active.current) {
        setProbes((current) => ({ ...current, [connection.id]: probe }));
      }
      if (
        !probe.ok &&
        probe.reason === "needs_sign_in" &&
        connection.signIn !== null
      ) {
        const listing = await rpc
          .call("connections.list", null)
          .catch(() => null);
        if (listing !== null && active.current) {
          setConnections(listing.connections);
        }
      }
    },
    [rpc],
  );

  const refresh = useCallback(
    (): Promise<Connection[] | null> =>
      rpc.call("connections.list", null).then(
        (listing) => {
          if (!active.current) return null;
          setConnections(listing.connections);
          setProjects(listing.projects);
          setThreadsOn(listing.threadsOn ?? {});
          setToolReview(listing.toolReview ?? {});
          return listing.connections;
        },
        (listError: unknown) => {
          if (active.current) setError(errorMessage(listError));
          return null;
        },
      ),
    [rpc],
  );

  const load = useCallback((): void => {
    void refresh().then((listed) => {
      for (const connection of listed ?? []) {
        if (connection.command === null) void test(connection);
      }
    });
  }, [refresh, test]);

  useEffect(() => {
    active.current = true;
    load();
    return () => {
      active.current = false;
    };
  }, [load]);

  useRealtime("access", () => void refresh());
  useRealtime("sign-in", (payload) => {
    const event = signInEvent(payload);
    if (event?.outcome !== "ended") return;
    void refresh().then((listed) => {
      const ended = listed?.find(
        (connection) => connection.id === event.connectionId,
      );
      if (ended !== undefined) void test(ended);
    });
  });

  const [usageLines, setUsageLines] = useState<Record<string, string>>({});
  const loadUsage = useCallback((): void => {
    rpc.call("usage.list", {}).then(
      (listed) => {
        if (!active.current) return;
        const lines: Record<string, string> = {};
        for (const entry of listed.connections) {
          const line = usageLine(entry.calls, entry.errors);
          if (line !== null) lines[entry.connectionId] = line;
        }
        setUsageLines(lines);
      },
      () => undefined,
    );
  }, [rpc]);
  useEffect(() => {
    loadUsage();
  }, [loadUsage]);
  useRealtime(ACTIVITY_CHANNEL, () => loadUsage());

  if (view.kind === "add") {
    const leave = (): void =>
      setView(
        view.homeProjectId === null
          ? { kind: "list" }
          : { kind: "projects", projectId: view.homeProjectId },
      );
    return (
      <div className="flex max-w-xl flex-col gap-3">
        <h3 className="text-base font-semibold text-foreground">
          Add connection
        </h3>
        <Tabs key={view.prefill?.pick ?? 0} defaultValue={view.tab}>
          <div className="max-w-full overflow-x-auto">
            <TabsList className="w-max">
              <TabsTrigger disabled={importBusy} value="remote">
                Remote server
              </TabsTrigger>
              <TabsTrigger disabled={importBusy} value="command">
                Local command
              </TabsTrigger>
              <TabsTrigger value="import">Import</TabsTrigger>
              <TabsTrigger disabled={importBusy} value="browse">
                Browse
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="browse">
            <BrowseRegistry
              onPick={(prefill) =>
                setView({
                  ...view,
                  tab: "remote",
                  prefill: { ...prefill, pick: (view.prefill?.pick ?? 0) + 1 },
                })
              }
            />
          </TabsContent>
          <TabsContent value="remote">
            <AddConnection
              projects={projects}
              homeProjectId={view.homeProjectId}
              {...(view.prefill === undefined ? {} : { initial: view.prefill })}
              onCancel={leave}
              onAdded={(connection, probe, addWarning) => {
                setConnections((current) => [...(current ?? []), connection]);
                setProbes((current) => ({
                  ...current,
                  [connection.id]: probe,
                }));
                setWarning(addWarning);
                setView({ kind: "connection", id: connection.id });
              }}
            />
          </TabsContent>
          <TabsContent value="command">
            <AddCommand
              projects={projects}
              homeProjectId={view.homeProjectId}
              onCancel={leave}
              onAdded={(connection, probe) => {
                setConnections((current) => [...(current ?? []), connection]);
                if (probe !== null) {
                  setProbes((current) => ({
                    ...current,
                    [connection.id]: probe,
                  }));
                }
                setWarning(null);
                setView({ kind: "connection", id: connection.id });
              }}
            />
          </TabsContent>
          <TabsContent value="import">
            <ImportTab
              busy={importBusy}
              setBusy={setImportBusy}
              onCancel={leave}
              onImported={(result) => {
                setConnections((current) => [
                  ...(current ?? []),
                  ...result.added.map((entry) => entry.connection),
                ]);
                setNotice(
                  [
                    `Imported ${result.added.length}.`,
                    ...result.added
                      .filter((e) => e.needsValues.length)
                      .map(
                        (e) =>
                          `${e.connection.name}: re-enter ${e.needsValues.join(", ")}.`,
                      ),
                    ...result.skipped.map((e) => `Skipped: ${e.reason}`),
                  ].join(" "),
                );
                setView({ kind: "list" });
              }}
            />
          </TabsContent>
        </Tabs>
      </div>
    );
  }

  if (view.kind === "projects") {
    return (
      <ProjectAccessView
        projects={projects}
        initialProjectId={view.projectId}
        onBack={() => setView({ kind: "list" })}
        onAddForProject={(projectId) =>
          setView({ kind: "add", tab: "remote", homeProjectId: projectId })
        }
      />
    );
  }

  const open =
    view.kind === "connection"
      ? connections?.find((connection) => connection.id === view.id)
      : undefined;
  if (open !== undefined) {
    return (
      <ConnectionPage
        key={open.id}
        connection={open}
        probe={probes[open.id]}
        projects={projects}
        threads={threadsOn[open.id] ?? []}
        warning={warning}
        review={toolReview[open.id] ?? REVIEWING}
        initialTab={
          view.kind === "connection" ? (view.tab ?? "overview") : "overview"
        }
        onBack={() => {
          setWarning(null);
          setView({ kind: "list" });
        }}
        onTest={() => test(open)}
        onSignInChanged={load}
        onChanged={(changed) => {
          setConnections(
            (current) =>
              current?.map((connection) =>
                connection.id === changed.id ? changed : connection,
              ) ?? null,
          );
        }}
        onRemoved={() => {
          setConnections(
            (current) =>
              current?.filter((connection) => connection.id !== open.id) ??
              null,
          );
          setView({ kind: "list" });
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setNotice("");
            setView({ kind: "projects", projectId: null });
          }}
        >
          By project
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setNotice("");
            setView({ kind: "add", tab: "import", homeProjectId: null });
          }}
        >
          Import
        </Button>
        <Button
          type="button"
          onClick={() => {
            setNotice("");
            setView({ kind: "add", tab: "remote", homeProjectId: null });
          }}
        >
          <Icon name="Plus" className="size-4" />
          Add connection
        </Button>
      </div>
      {connections === null || connections.length === 0 ? (
        <SettingsList label="Connections">
          <SettingsListMessage>
            {connections === null
              ? (error ?? "Loading the connections…")
              : "No connections yet. Add an MCP server and every agent in bb can use its tools."}
          </SettingsListMessage>
        </SettingsList>
      ) : (
        <div className="@container/connections overflow-hidden rounded-lg border border-border bg-card">
          <div
            aria-hidden
            className={`hidden ${ROW_COLUMNS} border-b border-border px-4 py-2 text-xs text-muted-foreground @min-[34rem]/connections:grid`}
          >
            <span className="col-span-2">Connection</span>
            <span>Status</span>
            <span>Available in</span>
            <span />
          </div>
          <ul aria-label="Connections" className="divide-y divide-border">
            {connections.map((connection) => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                probe={probes[connection.id]}
                projects={projects}
                threads={threadsOn[connection.id] ?? []}
                pending={toolReview[connection.id]?.pending ?? 0}
                usage={usageLines[connection.id] ?? null}
                onOpen={() =>
                  setView({ kind: "connection", id: connection.id })
                }
              />
            ))}
          </ul>
        </div>
      )}
      <OrganizationSignIn onChanged={load} />
    </div>
  );
}
