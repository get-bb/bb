import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  experimental_Icon as Icon,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { planAudience } from "./access-text.js";
import type { Audience, ProjectName } from "./access-text.js";
import { Avatar } from "./avatar.js";
import type { rpcContract } from "./server.js";
import { commandLine, splitCommandLine } from "./stdio/spec.js";
import { WhoCanUse } from "./who-can-use.js";

type Contract = typeof rpcContract;
type Connection = StandardSchemaV1InferOutput<
  Contract["connections.list"]["output"]
>["connections"][number];
type Probe = StandardSchemaV1InferOutput<
  Contract["connections.test"]["output"]
>;
type Review = StandardSchemaV1InferOutput<
  Contract["connections.reviewCommand"]["output"]
>;
type Machines = StandardSchemaV1InferOutput<
  Contract["imports.machines"]["output"]
>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function useMachines(): Machines | null {
  const rpc = useRpc<Contract>();
  const [machines, setMachines] = useState<Machines | null>(null);
  useEffect(() => {
    let active = true;
    rpc
      .call("imports.machines", null)
      .then((list) => {
        if (active) setMachines(list);
      })
      .catch(() => {
        if (active) setMachines({ machines: [], defaultId: null });
      });
    return () => {
      active = false;
    };
  }, [rpc]);
  return machines;
}

const MACHINE_POLL_MS = 15_000;

export const MachinesContext = createContext<Machines | null>(null);

function offlineIn(list: Machines | null, watched: string): string {
  const hosts = new Set(watched.split(" "));
  return (list?.machines ?? [])
    .filter(
      (machine) => machine.status !== "connected" && hosts.has(machine.id),
    )
    .map((machine) => machine.id)
    .sort()
    .join(" ");
}

export function useMachineStatus(
  hostIds: readonly string[],
  onBack: () => void,
): Machines | null {
  const rpc = useRpc<Contract>();
  const [machines, setMachines] = useState<Machines | null>(null);
  const back = useRef(onBack);
  const before = useRef("");
  const watched = [...new Set(hostIds)].sort().join(" ");
  const down = offlineIn(machines, watched);
  useEffect(() => {
    back.current = onBack;
  });
  useEffect(() => {
    const was = before.current.split(" ").filter(Boolean);
    before.current = down;
    if (was.some((id) => !down.split(" ").includes(id))) back.current();
  }, [down]);
  useEffect(() => {
    if (watched === "") return;
    let active = true;
    const load = (): void => {
      void rpc
        .call("imports.machines", null)
        .then((list) => {
          if (active) setMachines(list);
        })
        .catch(() => undefined);
    };
    if (down === "") {
      load();
      return () => {
        active = false;
      };
    }
    const timer = setInterval(load, MACHINE_POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [rpc, watched, down]);
  return machines;
}

export function machineNameOf(
  machines: Machines | null,
  hostId: string,
): string {
  return (
    machines?.machines.find((machine) => machine.id === hostId)?.name ?? hostId
  );
}

export function launchStatus(
  connection: Connection,
  probe: Probe | undefined,
  machines: Machines | null = null,
): { tone: string; text: string; detail: string } {
  const launch = connection.launch;
  if (launch === null) {
    return { tone: "bg-muted-foreground/40", text: "", detail: "" };
  }
  if (!launch.approved) {
    return {
      tone: "bg-warning",
      text: "Needs approval",
      detail: "It runs only after you approve exactly what it runs.",
    };
  }
  if (launch.missingValues.length > 0) {
    return {
      tone: "bg-warning",
      text: "Needs values",
      detail: `Enter ${launch.missingValues.join(", ")} before it can start.`,
    };
  }
  const machine = machines?.machines.find(
    (candidate) => candidate.id === connection.command?.hostId,
  );
  if (machine !== undefined && machine.status !== "connected") {
    return {
      tone: "bg-warning",
      text: "Machine offline",
      detail: `${machine.name} is offline. bb starts the command when the machine is back.`,
    };
  }
  if (probe !== undefined && !probe.ok) {
    return { tone: "bg-warning", text: "Can't start", detail: probe.error };
  }
  if (launch.running > 0) {
    return {
      tone: "bg-success",
      text: "Running",
      detail:
        probe?.ok === true
          ? `${probe.serverName} ${probe.serverVersion} · ${probe.toolCount === 1 ? "1 tool" : `${probe.toolCount} tools`}`
          : "Stops by itself after a while without use.",
    };
  }
  if (probe?.ok === true) {
    return {
      tone: "bg-success",
      text: "Ready",
      detail: `${probe.serverName} ${probe.serverVersion} · ${probe.toolCount === 1 ? "1 tool" : `${probe.toolCount} tools`}. Starts when an agent uses it.`,
    };
  }
  if (launch.lastExit !== null && launch.retryAt !== null) {
    return {
      tone: "bg-warning",
      text: "Can't start",
      detail: `It kept stopping, so bb waits until ${new Date(launch.retryAt).toLocaleTimeString()} before it starts it again.`,
    };
  }
  return {
    tone: "bg-muted-foreground/40",
    text: "Not running",
    detail: "Starts when an agent uses it.",
  };
}

function exitText(exit: NonNullable<Connection["launch"]>["lastExit"]): string {
  if (exit === null) return "";
  const how =
    exit.error ??
    (exit.signal !== null
      ? `stopped by ${exit.signal}`
      : `exited with code ${exit.code ?? "?"}`);
  return `Last stop: ${how}, ${new Date(exit.at).toLocaleString()}.`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </>
  );
}

export function LaunchFacts({
  machine,
  spec,
}: {
  machine: string;
  spec: NonNullable<Connection["command"]>;
}) {
  return (
    <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
      <Fact label="Machine">{machine}</Fact>
      <Fact label="Command">
        <code className="block rounded-md bg-muted px-2 py-1.5 font-mono text-xs [overflow-wrap:anywhere]">
          {commandLine(spec)}
        </code>
      </Fact>
      <Fact label="Working directory">
        {spec.cwd === null ? (
          "The home directory"
        ) : (
          <span className="font-mono text-xs">{spec.cwd}</span>
        )}
      </Fact>
      <Fact label="Environment">
        {spec.env.length === 0 ? (
          "Nothing of yours"
        ) : (
          <span className="font-mono text-xs">{spec.env.join(", ")}</span>
        )}
      </Fact>
    </dl>
  );
}

function ApprovalNotice({
  machine,
  warnings,
}: {
  machine: string;
  warnings: readonly string[];
}) {
  return (
    <>
      {warnings.map((warning) => (
        <p
          key={warning}
          className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
        >
          {warning}
        </p>
      ))}
      <p className="text-xs text-muted-foreground">
        It runs with your permissions on {machine}. This approval covers exactly
        what is shown: any change, or another machine, asks again.
      </p>
    </>
  );
}

interface EnvRow {
  key: number;
  name: string;
  value: string;
}

export function AddCommand({
  projects,
  homeProjectId,
  onCancel,
  onAdded,
}: {
  projects: readonly ProjectName[];
  homeProjectId: string | null;
  onCancel(): void;
  onAdded(connection: Connection, probe: Probe | null): void;
}) {
  const rpc = useRpc<Contract>();
  const machines = useMachines();
  const homeProject =
    homeProjectId === null
      ? null
      : (projects.find((project) => project.id === homeProjectId) ?? {
          id: homeProjectId,
          name: "this project",
        });
  const [step, setStep] = useState<"command" | "approve" | "ready">("command");
  const [line, setLine] = useState("");
  const [name, setName] = useState("");
  const [hostId, setHostId] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [cwd, setCwd] = useState("");
  const [env, setEnv] = useState<EnvRow[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [added, setAdded] = useState<{
    connection: Connection;
    probe: Probe | null;
  } | null>(null);
  const [audience, setAudience] = useState<Audience>(
    homeProject === null
      ? { kind: "all" }
      : { kind: "project", projectId: homeProject.id },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const host = hostId ?? machines?.defaultId ?? null;
  const split = splitCommandLine(line);
  const program = split.ok ? (split.argv[0] ?? "") : "";
  const fallbackName =
    program
      .split(/[\\/]/u)
      .pop()
      ?.replace(/\.(?:cmd|exe|bat)$/u, "") ?? "";
  const machine = host === null ? "" : machineNameOf(machines, host);

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (workError) {
      setError(errorMessage(workError));
    } finally {
      setBusy(false);
    }
  };

  const toReview = (): Promise<void> =>
    run(async () => {
      if (!split.ok) throw new Error(split.error);
      if (host === null) throw new Error("Pick the machine it runs on.");
      const [command = "", ...args] = split.argv;
      setReview(
        await rpc.call("connections.reviewCommand", {
          hostId: host,
          command,
          args,
          cwd: cwd.trim() === "" ? null : cwd.trim(),
          env: env.map((row) => row.name.trim()).filter((n) => n !== ""),
        }),
      );
      setStep("approve");
    });

  const approve = (): Promise<void> =>
    run(async () => {
      if (review === null) return;
      const result = await rpc.call("connections.addCommand", {
        connection: {
          name:
            name.trim() === "" ? fallbackName || "Local server" : name.trim(),
          command: review.spec,
          env: Object.fromEntries(
            env
              .filter((row) => row.name.trim() !== "" && row.value !== "")
              .map((row) => [row.name.trim(), row.value]),
          ),
          enabled: false,
        },
        approveDigest: review.digest,
      });
      setEnv((rows) => rows.map((row) => ({ ...row, value: "" })));
      setAdded(result);
      setStep("ready");
    });

  const finish = (): Promise<void> =>
    run(async () => {
      if (added === null) return;
      const plan = planAudience(added.connection, audience);
      let connection = added.connection;
      if (plan.update !== null) {
        connection = (
          await rpc.call("connections.update", {
            connection: connection.id,
            update: plan.update,
          })
        ).connection;
      }
      for (const { projectId, override } of plan.overrides) {
        connection = (
          await rpc.call("access.setProject", {
            projectId,
            connection: connection.id,
            override,
          })
        ).connection;
      }
      onAdded(connection, added.probe);
    });

  const stepLabel =
    step === "command"
      ? "Step 1 of 3"
      : step === "approve"
        ? "Step 2 of 3"
        : "Step 3 of 3";

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <p className="text-xs text-muted-foreground">{stepLabel}</p>
      {step === "command" ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void toReview();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="mcp-command-line">Command</Label>
            <Input
              id="mcp-command-line"
              required
              autoFocus
              spellCheck={false}
              autoCapitalize="none"
              autoComplete="off"
              placeholder="npx -y @playwright/mcp@0.0.41 --headless"
              className="font-mono"
              value={line}
              disabled={busy}
              onChange={(event) => setLine(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              A program that speaks MCP. bb starts it; your agents do not. No
              shell: quotes group words, nothing else is expanded.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-command-machine">Runs on</Label>
            <select
              id="mcp-command-machine"
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={host ?? ""}
              disabled={busy || machines === null}
              onChange={(event) => setHostId(event.target.value)}
            >
              {host === null ? (
                <option value="">
                  {machines === null ? "Loading…" : "No machines"}
                </option>
              ) : null}
              {machines?.machines.map((entry) => (
                <option
                  key={entry.id}
                  value={entry.id}
                  disabled={entry.status !== "connected"}
                >
                  {entry.name}
                  {entry.status === "connected" ? "" : " (offline)"}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-command-name">Name</Label>
            <Input
              id="mcp-command-name"
              maxLength={80}
              placeholder={fallbackName || "Name"}
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <Collapsible open={more} onOpenChange={setMore}>
            <CollapsibleTrigger className="flex items-center gap-1.5 text-sm text-foreground">
              <Icon
                name={more ? "ChevronDown" : "ChevronRight"}
                className="size-3.5 text-muted-foreground"
              />
              Working directory and environment
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="mcp-command-cwd">Working directory</Label>
                <Input
                  id="mcp-command-cwd"
                  spellCheck={false}
                  autoCapitalize="none"
                  placeholder="The home directory"
                  className="font-mono"
                  value={cwd}
                  disabled={busy}
                  onChange={(event) => setCwd(event.target.value)}
                />
              </div>
              <fieldset className="space-y-2">
                <legend className="mb-1.5 text-sm text-foreground">
                  Environment variables
                </legend>
                {env.map((row, index) => (
                  <div
                    key={row.key}
                    className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] gap-2"
                  >
                    <Input
                      aria-label={`Variable ${index + 1} name`}
                      spellCheck={false}
                      autoCapitalize="characters"
                      placeholder="NAME"
                      className="font-mono"
                      value={row.name}
                      disabled={busy}
                      onChange={(event) =>
                        setEnv((rows) =>
                          rows.map((candidate) =>
                            candidate.key === row.key
                              ? { ...candidate, name: event.target.value }
                              : candidate,
                          ),
                        )
                      }
                    />
                    <Input
                      aria-label={`Variable ${index + 1} value`}
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="Value"
                      className="font-mono"
                      value={row.value}
                      disabled={busy}
                      onChange={(event) =>
                        setEnv((rows) =>
                          rows.map((candidate) =>
                            candidate.key === row.key
                              ? { ...candidate, value: event.target.value }
                              : candidate,
                          ),
                        )
                      }
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove variable ${index + 1}`}
                      disabled={busy}
                      onClick={() =>
                        setEnv((rows) =>
                          rows.filter((candidate) => candidate.key !== row.key),
                        )
                      }
                    >
                      <Icon name="X" className="size-4" />
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || env.length >= 64}
                  onClick={() =>
                    setEnv((rows) => [
                      ...rows,
                      {
                        key: (rows.at(-1)?.key ?? 0) + 1,
                        name: "",
                        value: "",
                      },
                    ])
                  }
                >
                  <Icon name="Plus" className="size-3.5" />
                  Add variable
                </Button>
                <p className="text-xs text-muted-foreground">
                  Values are sealed on this bb server and handed only to this
                  command. Only the names are shown again.
                </p>
              </fieldset>
            </CollapsibleContent>
          </Collapsible>
          {error === null ? null : (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <p className="mr-auto text-xs text-muted-foreground">
              Nothing runs until you approve it.
            </p>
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
              disabled={busy || line.trim() === "" || host === null}
            >
              {busy ? "Checking…" : "Continue"}
            </Button>
          </div>
        </form>
      ) : null}
      {step === "approve" && review !== null ? (
        <section
          aria-labelledby="mcp-command-approve"
          className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4"
        >
          <h4
            id="mcp-command-approve"
            className="text-sm font-semibold text-foreground"
          >
            Run this command on {review.machine}?
          </h4>
          <LaunchFacts machine={review.machine} spec={review.spec} />
          <ApprovalNotice machine={review.machine} warnings={review.warnings} />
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
              onClick={() => setStep("command")}
            >
              Back
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => void approve()}
            >
              {busy ? "Starting…" : "Approve and run"}
            </Button>
          </div>
        </section>
      ) : null}
      {step === "ready" && added !== null ? (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3 rounded-lg border border-border bg-card p-3">
            <Avatar name={added.connection.name} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">
                {added.connection.name}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {added.probe === null
                  ? "Approved. It starts when an agent uses it."
                  : added.probe.ok
                    ? `Started on ${machine} · ${added.probe.toolCount === 1 ? "1 tool" : `${added.probe.toolCount} tools`}`
                    : added.probe.error}
              </p>
            </div>
            <span className="text-xs text-muted-foreground">
              {added.probe?.ok === true ? "Ready" : "Added"}
            </span>
          </div>
          <fieldset className="space-y-2.5">
            <legend className="mb-2.5 text-sm font-medium text-foreground">
              Who can use it
            </legend>
            <WhoCanUse
              id="mcp-command-audience"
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
              disabled={
                busy ||
                (audience.kind === "some" && audience.projectIds.length === 0)
              }
              onClick={() => void finish()}
            >
              {busy ? "Saving…" : "Add connection"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Row({
  label,
  children,
  action,
}: {
  label: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)_auto] items-start gap-3 border-b border-border py-3 text-sm last:border-b-0 max-sm:grid-cols-[minmax(0,1fr)_auto]">
      <span className="text-muted-foreground max-sm:col-span-2">{label}</span>
      <div className="min-w-0">{children}</div>
      {action ?? <span />}
    </div>
  );
}

export function CommandRows({
  connection,
  onChanged,
}: {
  connection: Connection;
  onChanged(connection: Connection): void;
}) {
  const rpc = useRpc<Contract>();
  const known = useContext(MachinesContext);
  const fetched = useMachines();
  const machines = known ?? fetched;
  const [confirming, setConfirming] = useState(false);
  const [entering, setEntering] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spec = connection.command;
  const launch = connection.launch;
  if (spec === null || launch === null) return null;
  const machine = machineNameOf(machines, spec.hostId);

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (workError) {
      setError(errorMessage(workError));
    } finally {
      setBusy(false);
    }
  };
  const loadLogs = (): void => {
    void rpc
      .call("connections.logs", { connection: connection.id })
      .then((result) => setLogs(result.lines))
      .catch((logError: unknown) => setLogs([errorMessage(logError)]));
  };

  return (
    <>
      <Row
        label="Command"
        action={
          launch.approved ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  onChanged(
                    (
                      await rpc.call("connections.revokeLaunch", {
                        connection: connection.id,
                      })
                    ).connection,
                  );
                })
              }
            >
              Revoke
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={busy || confirming}
              onClick={() => setConfirming(true)}
            >
              Approve and run…
            </Button>
          )
        }
      >
        <code className="block font-mono text-xs text-foreground [overflow-wrap:anywhere]">
          {commandLine(spec)}
        </code>
        <p className="mt-1 text-xs text-muted-foreground">
          On {machine}
          {spec.cwd === null ? "" : ` in ${spec.cwd}`}.{" "}
          {launch.approved
            ? `Approved${launch.approvedBy?.startsWith("user:thread:") ? " in a thread" : ""}${launch.approvedAt === null ? "" : ` on ${new Date(launch.approvedAt).toLocaleDateString()}`}.`
            : "Not approved: it runs only after you approve it."}
        </p>
      </Row>
      {confirming ? (
        <section
          aria-labelledby="mcp-launch-confirm"
          className="my-3 flex flex-col gap-4 rounded-lg border border-border bg-card p-4"
        >
          <h4
            id="mcp-launch-confirm"
            className="text-sm font-semibold text-foreground"
          >
            Run this command on {machine}?
          </h4>
          <LaunchFacts machine={machine} spec={spec} />
          <ApprovalNotice machine={machine} warnings={[]} />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await rpc.call("connections.approveLaunch", {
                    connection: connection.id,
                    digest: launch.digest,
                  });
                  setConfirming(false);
                  onChanged(result.connection);
                })
              }
            >
              {busy ? "Starting…" : "Approve and run"}
            </Button>
          </div>
        </section>
      ) : null}
      {spec.env.length === 0 ? null : (
        <Row
          label="Environment"
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setEntering((current) => !current)}
            >
              {entering ? "Cancel" : "Enter values"}
            </Button>
          }
        >
          <span className="font-mono text-xs text-foreground">
            {spec.env.join(", ")}
          </span>
          <p className="mt-1 text-xs text-muted-foreground">
            {launch.missingValues.length === 0
              ? "Every value is set. Values are never shown."
              : `Missing: ${launch.missingValues.join(", ")}.`}
          </p>
        </Row>
      )}
      {entering ? (
        <form
          className="flex flex-col gap-2 border-b border-border py-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const filled = Object.fromEntries(
                Object.entries(values).filter(([, value]) => value !== ""),
              );
              const result = await rpc.call("connections.setEnvValues", {
                connection: connection.id,
                values: filled,
              });
              setValues({});
              setEntering(false);
              onChanged(result.connection);
            });
          }}
        >
          {spec.env.map((envName) => (
            <div key={envName} className="space-y-1.5">
              <Label
                htmlFor={`mcp-env-${envName}`}
                className="font-mono text-xs"
              >
                {envName}
              </Label>
              <Input
                id={`mcp-env-${envName}`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                placeholder={
                  launch.missingValues.includes(envName)
                    ? "Not set"
                    : "Keep the current value"
                }
                value={values[envName] ?? ""}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [envName]: event.target.value,
                  }))
                }
              />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            A new value takes effect the next time it starts. It needs no new
            approval.
          </p>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy}>
              Save
            </Button>
          </div>
        </form>
      ) : null}
      <Collapsible
        open={logsOpen}
        onOpenChange={(open) => {
          setLogsOpen(open);
          if (open) loadLogs();
        }}
        className="py-3"
      >
        <div className="flex items-center gap-2">
          <CollapsibleTrigger className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            <Icon
              name={logsOpen ? "ChevronDown" : "ChevronRight"}
              className="size-3.5"
            />
            Output and exits
          </CollapsibleTrigger>
          {logsOpen ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto h-7"
              onClick={loadLogs}
            >
              Refresh
            </Button>
          ) : null}
        </div>
        <CollapsibleContent className="mt-2 space-y-1.5">
          <p className="text-xs text-muted-foreground">
            {exitText(launch.lastExit) ||
              "What it wrote to stderr lately. Environment values are hidden."}
          </p>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-mono text-xs text-foreground">
            {logs === null
              ? "Loading…"
              : logs.length === 0
                ? "Nothing yet."
                : logs.join("\n")}
          </pre>
        </CollapsibleContent>
      </Collapsible>
      {error === null ? null : (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
