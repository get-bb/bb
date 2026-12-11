import { useMemo, useState } from "react";
import {
  experimental_Icon as Icon,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  approvalPayloadSchema,
  secretPayloadSchema,
  toolApprovalPayloadSchema,
  type ToolApprovalDecision,
  type AudiencePicker,
  type ProjectsChoice,
  type ThreadsChoice,
} from "./cards.js";
import { KeyArea, KeyField, keyProblem } from "./key-field.js";
import { ShowServerCard } from "./server-card-view.js";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function Unreadable({ cancel }: { cancel(): Promise<void> }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground" role="alert">
        This request could not be displayed.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => void cancel().catch(() => undefined)}
      >
        Close
      </Button>
    </div>
  );
}

interface Picked {
  projects: ProjectsChoice;
  threads: ThreadsChoice;
}

function initialPick(audience: AudiencePicker | null, digest: string): Picked {
  const start =
    audience?.choices.find((choice) => choice.digest === digest) ??
    audience?.choices[0];
  return {
    projects: start?.projects ?? "all",
    threads: start?.threads ?? "every",
  };
}

function AudienceRow<Value extends string>({
  id,
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  options: readonly { value: Value; label: string; detail: string }[];
  value: Value;
  disabled: boolean;
  onChange(next: Value): void;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <div className="contents">
      <dt id={`${id}-label`} className="text-muted-foreground">
        {label}
      </dt>
      <dd className="min-w-0">
        <RadioGroup
          aria-labelledby={`${id}-label`}
          value={value}
          disabled={disabled}
          onValueChange={(next) => {
            const found = options.find((option) => option.value === next);
            if (found !== undefined) onChange(found.value);
          }}
          className="flex flex-wrap gap-x-4 gap-y-1.5"
        >
          {options.map((option) => (
            <div key={option.value} className="flex items-center gap-2">
              <RadioGroupItem
                id={`${id}-${option.value}`}
                value={option.value}
              />
              <Label
                htmlFor={`${id}-${option.value}`}
                className="text-sm font-normal text-foreground"
              >
                {option.label}
              </Label>
            </div>
          ))}
        </RadioGroup>
        {selected === undefined ? null : (
          <span className="mt-1 block text-xs text-muted-foreground">
            {selected.detail}
          </span>
        )}
      </dd>
    </div>
  );
}

export function ApprovalCard({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const parsed = useMemo(
    () => approvalPayloadSchema.safeParse(interaction.payload),
    [interaction.payload],
  );
  const [busy, setBusy] = useState<"approve" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked>(() =>
    parsed.success
      ? initialPick(parsed.data.audience, parsed.data.digest)
      : { projects: "all", threads: "every" },
  );
  if (!parsed.success) return <Unreadable cancel={cancel} />;
  const payload = parsed.data;
  const { audience } = payload;
  const approvedDigest =
    audience === null
      ? payload.digest
      : (audience.choices.find(
          (choice) =>
            choice.projects === picked.projects &&
            choice.threads === picked.threads,
        )?.digest ?? null);
  const answer = async (decision: "approve" | "decline") => {
    if (decision === "approve" && approvedDigest === null) {
      setError("That choice is not offered. Pick another one.");
      return;
    }
    setBusy(decision);
    setError(null);
    try {
      await submit(
        decision === "approve"
          ? {
              decision,
              proposalId: payload.proposalId,
              digest: approvedDigest,
            }
          : { decision, proposalId: payload.proposalId },
      );
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(null);
    }
  };
  return (
    <section
      className="@container/approval flex min-w-0 flex-col gap-3"
      aria-label={payload.title}
    >
      <h3 className="text-sm font-semibold text-foreground">{payload.title}</h3>
      <dl className="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm">
        {payload.rows.map((entry, index) => (
          <div key={`${entry.label}-${index}`} className="contents">
            <dt className="text-muted-foreground">{entry.label}</dt>
            <dd className="min-w-0">
              <span
                className={
                  entry.mono
                    ? "break-all font-mono text-xs text-foreground"
                    : "text-foreground"
                }
              >
                {entry.value}
              </span>
              {entry.detail === null ? null : (
                <span className="block text-xs text-muted-foreground">
                  {entry.detail}
                </span>
              )}
            </dd>
          </div>
        ))}
        {audience === null ? null : (
          <>
            <AudienceRow
              id={`mcp-approval-${interaction.id}-projects`}
              label="Projects"
              options={audience.projects}
              value={picked.projects}
              disabled={busy !== null}
              onChange={(projects) =>
                setPicked((current) => ({ ...current, projects }))
              }
            />
            <AudienceRow
              id={`mcp-approval-${interaction.id}-threads`}
              label="Threads"
              options={audience.threads}
              value={picked.threads}
              disabled={busy !== null}
              onChange={(threads) =>
                setPicked((current) => ({ ...current, threads }))
              }
            />
          </>
        )}
      </dl>
      {payload.warnings.length === 0 ? null : (
        <ul className="space-y-1.5" aria-label="Warnings">
          {payload.warnings.map((warning) => (
            <li
              key={warning}
              className="flex items-start gap-2 rounded-md border border-surface-destructive-border bg-surface-destructive px-2.5 py-2 text-xs text-destructive-text"
            >
              <Icon
                name="AlertTriangle"
                className="mt-0.5 size-3.5 shrink-0"
                aria-hidden
              />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      )}
      {payload.cardAddress === undefined ? null : (
        <ShowServerCard address={payload.cardAddress} />
      )}
      <p className="text-xs text-muted-foreground">
        {payload.requestedBy}
        {payload.reason === null ? null : (
          <>
            {" "}
            It says: <q className="text-foreground">{payload.reason}</q>
          </>
        )}
      </p>
      {error === null ? null : (
        <p className="text-xs text-destructive-text" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => void answer("decline")}
        >
          Decline
        </Button>
        <Button
          type="button"
          size="sm"
          variant={payload.destructive ? "destructive" : "default"}
          disabled={busy !== null}
          onClick={() => void answer("approve")}
        >
          {payload.approveLabel}
        </Button>
      </div>
    </section>
  );
}

export function SecretCard({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const parsed = useMemo(
    () => secretPayloadSchema.safeParse(interaction.payload),
    [interaction.payload],
  );
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!parsed.success) return <Unreadable cancel={cancel} />;
  const payload = parsed.data;
  const save = async () => {
    for (const field of payload.fields) {
      const problem = keyProblem(
        field.name,
        values[field.name] ?? "",
        field.display,
      );
      if (problem !== null) {
        setError(problem);
        return;
      }
    }
    setError(null);
    setBusy(true);
    try {
      await submit({
        proposalId: payload.proposalId,
        digest: payload.digest,
        values: Object.fromEntries(
          payload.fields.map((field) => [field.name, values[field.name] ?? ""]),
        ),
      });
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };
  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      aria-label={payload.title}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="space-y-0.5">
        <h3 className="text-sm font-semibold text-foreground">
          {payload.title}
        </h3>
        <p className="text-xs text-muted-foreground">{payload.description}</p>
      </div>
      {payload.fields.map((field) => {
        const id = `mcp-secret-${interaction.id}-${field.name}`;
        const change = (value: string): void =>
          setValues((current) => ({ ...current, [field.name]: value }));
        const shared = {
          id,
          name: field.name,
          hideLabel: payload.fields.length === 1,
          description: field.description,
          placeholder: field.placeholder,
          value: values[field.name] ?? "",
          disabled: busy,
          onChange: change,
        };
        if (field.display === "area")
          return <KeyArea key={field.name} {...shared} />;
        if (field.display === "plain")
          return (
            <div key={field.name} className="min-w-0 space-y-1.5">
              <Label htmlFor={id} className="font-mono text-xs font-semibold">
                {field.name}
              </Label>
              {field.description === null ? null : (
                <p className="text-xs text-muted-foreground">
                  {field.description}
                </p>
              )}
              <Input
                id={id}
                name={field.name}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder={field.placeholder ?? undefined}
                className="font-mono"
                value={shared.value}
                disabled={busy}
                onChange={(event) => change(event.target.value)}
              />
            </div>
          );
        return <KeyField key={field.name} {...shared} />;
      })}
      {error === null ? null : (
        <p className="text-xs text-destructive-text" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void cancel().catch(() => setBusy(false));
          }}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {payload.saveLabel}
        </Button>
      </div>
    </form>
  );
}

export function ToolApprovalCard({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const parsed = useMemo(
    () => toolApprovalPayloadSchema.safeParse(interaction.payload),
    [interaction.payload],
  );
  const [busy, setBusy] = useState<ToolApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!parsed.success) return <Unreadable cancel={cancel} />;
  const payload = parsed.data;
  const answer = async (decision: ToolApprovalDecision) => {
    setBusy(decision);
    setError(null);
    try {
      await submit({
        decision,
        proposalId: payload.proposalId,
        digest: payload.digest,
      });
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(null);
    }
  };
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label={payload.title}>
      <h3 className="text-sm font-semibold text-foreground">{payload.title}</h3>
      <dl className="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm">
        {payload.rows.map((entry, index) => (
          <div key={`${entry.label}-${index}`} className="contents">
            <dt className="text-muted-foreground">{entry.label}</dt>
            <dd className="min-w-0">
              {entry.mono ? (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-foreground">
                  {entry.value}
                </pre>
              ) : (
                <span className="text-foreground">{entry.value}</span>
              )}
              {entry.detail === null ? null : (
                <span className="block text-xs text-muted-foreground">
                  {entry.detail}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {payload.warnings.length === 0 ? null : (
        <ul className="space-y-1.5" aria-label="What the server says">
          {payload.warnings.map((warning) => (
            <li
              key={warning}
              className="flex items-start gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground"
            >
              <Icon
                name="AlertTriangle"
                className="mt-0.5 size-3.5 shrink-0"
                aria-hidden
              />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">{payload.note}</p>
      {error === null ? null : (
        <p className="text-xs text-destructive-text" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => void answer("decline")}
        >
          Deny
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void answer("thread")}
        >
          Always allow in this thread
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy !== null}
          onClick={() => void answer("once")}
        >
          Allow once
        </Button>
      </div>
    </section>
  );
}
