/**
 * Agents' own: what the workspace spent this month and what it may spend. The shapes are the
 * usage plugin's (`plugins/usage/contract.ts`): `GET /usage`, `PUT /usage/budget` and
 * `PUT /usage/limits`.
 */
import { useState } from "react";

import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
} from "@astryxdesign/core/Table";
import { TextInput } from "@astryxdesign/core/TextInput";
import { api, errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  AgentsSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "./AgentsSettingsPage";
import type { AgentsMe } from "./me";

interface Tally {
  readonly input: number;
  readonly output: number;
  readonly cost: number;
}

type LimitSource = "workspace" | "default" | "none";

interface Budget {
  readonly monthlyUsd: number | null;
  readonly source: LimitSource;
  readonly spentUsd: number;
  readonly remainingUsd: number | null;
  readonly reached: boolean;
}

interface Limits {
  readonly perRoundUsd: number | null;
  readonly perRoundSource: LimitSource;
  readonly perThreadUsd: number | null;
  readonly perThreadSource: LimitSource;
}

interface UsageSummary {
  /** `YYYY-MM` (UTC). */
  readonly month: string;
  readonly total: Tally;
  readonly members: ReadonlyArray<
    Tally & { userId: string | null; name: string | null }
  >;
  readonly models: ReadonlyArray<Tally & { model: string }>;
  /** `title` is null for a thread the caller may not read, and for one that is gone. */
  readonly threads: ReadonlyArray<
    Tally & { threadId: string; title: string | null }
  >;
  readonly otherThreads: Tally;
  readonly signIns: { readonly personal: Tally; readonly workspace: Tally };
  readonly budget: Budget;
  readonly limits: Limits;
}

/** What the writes answer with: the limits as they now stand. */
interface Left {
  readonly budget: Budget;
  readonly limits: Limits;
}

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const count = new Intl.NumberFormat("en-US");

/** Dollars to the cent; an amount under a cent keeps the digits that say it is not nothing. */
export function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) return `$${amount.toFixed(4)}`;
  return dollars.format(amount);
}

function monthLabel(month: string): string {
  const [year, index] = month.split("-").map(Number);
  if (year === undefined || index === undefined) return month;
  return new Date(Date.UTC(year, index - 1, 1)).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

const tokens = (tally: Tally) =>
  `${count.format(tally.input)} tokens in, ${count.format(tally.output)} out`;

function SpendTable({
  label,
  head,
  rows,
  empty,
}: {
  readonly label: string;
  readonly head: string;
  readonly rows: ReadonlyArray<{
    key: string;
    name: string;
    mono?: boolean;
    tally: Tally;
  }>;
  readonly empty: string;
}) {
  if (rows.length === 0) return <SettingsEmptyRow>{empty}</SettingsEmptyRow>;
  return (
    <div className="overflow-x-auto">
      <Table aria-label={label} density="compact">
        <TableHeader>
          <TableRow isHeaderRow>
            <TableHeaderCell>{head}</TableHeaderCell>
            <TableHeaderCell className="text-right">Tokens in</TableHeaderCell>
            <TableHeaderCell className="text-right">Tokens out</TableHeaderCell>
            <TableHeaderCell className="text-right">Cost</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.key} data-usage-row={row.key}>
              <TableCell
                className={
                  row.mono
                    ? "max-w-72 truncate font-mono text-foreground"
                    : "max-w-72 truncate text-foreground"
                }
              >
                {row.name}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {count.format(row.tally.input)}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {count.format(row.tally.output)}
              </TableCell>
              <TableCell
                className="text-right tabular-nums text-foreground"
                data-usage-cost
              >
                {formatUsd(row.tally.cost)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function sourceNote(source: LimitSource, value: number | null): string {
  if (source === "default" && value !== null) {
    return ` Now the deployment's default, ${formatUsd(value)}.`;
  }
  return "";
}

/** A limit in dollars: typed, and saved on Enter or on leaving the field. Empty is no limit. */
function LimitRow({
  title,
  description,
  label,
  value,
  source,
  reason,
  save,
}: {
  readonly title: string;
  readonly description: string;
  readonly label: string;
  readonly value: number | null;
  readonly source: LimitSource;
  readonly reason: string | null;
  readonly save: (next: number | null) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Only a limit of the workspace's own is in the field; the deployment's is said beside it.
  const own = source === "workspace" && value !== null ? String(value) : "";
  // What is being typed; null while the field is not in use, when it shows the saved limit.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    const trimmed = text.trim().replace(/^\$/, "");
    const next = trimmed === "" ? null : Number(trimmed);
    if (next !== null && (!Number.isFinite(next) || next < 0)) {
      setError(
        `${title}: type an amount in dollars, or leave it empty for no limit.`,
      );
      return;
    }
    setError(null);
    if (trimmed === own) return;
    setSaving(true);
    save(next).then(
      () => setSaving(false),
      (cause: unknown) => {
        setSaving(false);
        setError(errorMessage(cause));
      },
    );
  };
  return (
    <SettingsRow
      title={title}
      description={`${description}${sourceNote(source, value)}`}
      status={
        error === null ? undefined : (
          <span role="alert" className="text-destructive-foreground">
            {error}
          </span>
        )
      }
      control={
        <DisabledReason reason={reason}>
          <span className="flex items-center">
            <TextInput
              startIcon={
                <span
                  aria-hidden
                  className="text-(length:--text-body-size) text-muted-foreground"
                >
                  $
                </span>
              }
              size="sm"
              width={112}
              inputMode="decimal"
              label={label}
              isLabelHidden
              placeholder={
                source === "default" && value !== null
                  ? String(value)
                  : "No limit"
              }
              isDisabled={reason !== null || saving}
              value={draft ?? own}
              onChange={setDraft}
              onFocus={() => setDraft(own)}
              onBlur={() => {
                const typed = draft ?? own;
                setDraft(null);
                commit(typed);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  (event.currentTarget as HTMLInputElement).blur();
                }
              }}
            />
          </span>
        </DisabledReason>
      }
    />
  );
}

function UsageBody({ state }: { readonly state: AgentsMe }) {
  const usage = useApiQuery("usage", (signal) =>
    api.get<UsageSummary>("/usage", { signal }),
  );

  const summary = usage.data;
  if (summary === undefined) {
    return usage.error ? (
      <SettingsError>{usage.error.message}</SettingsError>
    ) : (
      <SettingsNote>Loading usage</SettingsNote>
    );
  }

  const apply = (left: Left) =>
    usage.setData({ ...summary, budget: left.budget, limits: left.limits });
  const { budget, limits, signIns } = summary;
  const reason = state.ownerOnlyReason;
  const personName = (userId: string | null, name: string | null) =>
    userId === null ? "Nobody (schedules and the like)" : (name ?? userId);
  // The server names a thread where the person may read it; any other keeps its id.
  const threadRows = summary.threads.map(
    (thread): { key: string; name: string; mono?: boolean; tally: Tally } =>
      thread.title
        ? { key: thread.threadId, name: thread.title, tally: thread }
        : {
            key: thread.threadId,
            name: thread.threadId,
            mono: true,
            tally: thread,
          },
  );
  const other = summary.otherThreads;
  if (other.cost > 0 || other.input > 0 || other.output > 0) {
    threadRows.push({ key: "other", name: "All other threads", tally: other });
  }

  return (
    <>
      <SettingsError>{usage.error?.message}</SettingsError>
      <SettingsSection title={`Spend in ${monthLabel(summary.month)}`}>
        <SettingsRow
          title="Paid by the deployment"
          description={`${tokens(summary.total)}. This is what counts against the limits below.`}
          control={
            <span
              className="text-(length:--text-body-size) tabular-nums text-foreground"
              data-usage-total
            >
              {formatUsd(summary.total.cost)}
            </span>
          }
        />
        <SettingsRow
          title="On people's own sign-ins"
          description={`${tokens(signIns.personal)}. Subscriptions and keys people signed in with themselves. A subscription has no price by the token, so it shows as $0.00. Counts against no limit.`}
          control={
            <span
              className="text-(length:--text-body-size) tabular-nums text-foreground"
              data-usage-personal
            >
              {formatUsd(signIns.personal.cost)}
            </span>
          }
        />
        <SettingsRow
          title="On the workspace's sign-ins"
          description={`${tokens(signIns.workspace)}. Subscriptions and keys shared with the workspace. Counts against no limit.`}
          control={
            <span
              className="text-(length:--text-body-size) tabular-nums text-foreground"
              data-usage-workspace
            >
              {formatUsd(signIns.workspace.cost)}
            </span>
          }
        />
      </SettingsSection>

      <SettingsSection title="Limits">
        <LimitRow
          title="Per month"
          label="Limit per month in dollars"
          description={
            budget.monthlyUsd === null
              ? "What the workspace may spend in a calendar month (UTC). Once reached, new work is refused."
              : `${formatUsd(budget.spentUsd)} of ${formatUsd(budget.monthlyUsd)} spent${
                  budget.reached
                    ? ": the limit is reached, and new work is refused"
                    : ""
                }. Counted by calendar month (UTC).`
          }
          value={budget.monthlyUsd}
          source={budget.source}
          reason={reason}
          save={async (monthlyUsd) =>
            apply(await api.put<Left>("/usage/budget", { monthlyUsd }))
          }
        />
        <LimitRow
          title="Per thread"
          label="Limit per thread in dollars"
          description="What one thread may cost in all. Reaching it stops the thread and refuses new messages to it."
          value={limits.perThreadUsd}
          source={limits.perThreadSource}
          reason={reason}
          save={async (perThreadUsd) =>
            apply(await api.put<Left>("/usage/limits", { perThreadUsd }))
          }
        />
        <LimitRow
          title="Per round"
          label="Limit per round in dollars"
          description="What the work one message sets off may cost, until the thread comes to rest. Reaching it stops the round."
          value={limits.perRoundUsd}
          source={limits.perRoundSource}
          reason={reason}
          save={async (perRoundUsd) =>
            apply(await api.put<Left>("/usage/limits", { perRoundUsd }))
          }
        />
      </SettingsSection>

      <SettingsSection title="By person">
        <SpendTable
          label="Spend by person"
          head="Person"
          empty="Nobody has spent anything this month."
          rows={summary.members.map((member) => ({
            key: member.userId ?? "nobody",
            name: personName(member.userId, member.name),
            tally: member,
          }))}
        />
      </SettingsSection>

      <SettingsSection title="By thread">
        <SpendTable
          label="Spend by thread"
          head="Thread"
          empty="No thread has spent anything this month."
          rows={threadRows}
        />
      </SettingsSection>

      <SettingsSection title="By model">
        <SpendTable
          label="Spend by model"
          head="Model"
          empty="No model has been used this month."
          rows={summary.models.map((model) => ({
            key: model.model,
            name: model.model,
            mono: true,
            tally: model,
          }))}
        />
      </SettingsSection>
      <SettingsNote>
        The tables count what the deployment paid for. Amounts are US dollars.
      </SettingsNote>
    </>
  );
}

export function WorkspaceUsageSettings() {
  return (
    <AgentsSettingsPage scope="workspace">
      {(state) => <UsageBody state={state} />}
    </AgentsSettingsPage>
  );
}
