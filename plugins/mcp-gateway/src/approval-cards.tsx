import { useMemo, useState } from "react";
import {
  experimental_Icon as Icon,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { approvalPayloadSchema, secretPayloadSchema } from "./cards.js";
import { KeyField, keyProblem } from "./key-field.js";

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
  if (!parsed.success) return <Unreadable cancel={cancel} />;
  const payload = parsed.data;
  const answer = async (decision: "approve" | "decline") => {
    setBusy(decision);
    setError(null);
    try {
      await submit(
        decision === "approve"
          ? {
              decision,
              proposalId: payload.proposalId,
              digest: payload.digest,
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
      const problem = keyProblem(field.name, values[field.name] ?? "");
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
      {payload.fields.map((field) => (
        <KeyField
          key={field.name}
          id={`mcp-secret-${interaction.id}-${field.name}`}
          name={field.name}
          hideLabel={payload.fields.length === 1}
          description={field.description}
          placeholder={field.placeholder}
          value={values[field.name] ?? ""}
          disabled={busy}
          onChange={(value) =>
            setValues((current) => ({ ...current, [field.name]: value }))
          }
        />
      ))}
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
