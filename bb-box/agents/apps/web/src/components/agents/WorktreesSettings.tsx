/**
 * Agents' own: the worktrees the person's threads made, on every computer, and, for the owner,
 * when the server cleans them up. Each person sees and removes only her own; the rules are the
 * owner's. A worktree is only ever removed where nothing in it would be lost: the server keeps
 * one with uncommitted changes or something running in it, and keeps a branch with commits.
 * Removing one no thread stands behind is asked about first.
 */
import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Link } from "@astryxdesign/core/Link";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { Switch } from "@astryxdesign/core/Switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
} from "@astryxdesign/core/Table";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  AgentsSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "./AgentsSettingsPage";
import { MachinesConfirm } from "./MachinesConfirm";
import {
  byMachine,
  formatAgo,
  formatBytes,
  isOrphaned,
  keyOf,
  mergedOrOrphaned,
  repositoryName,
  summarize,
  worktreesApi,
  type Worktree,
  type WorktreeOutcome,
  type WorktreeRules,
} from "./WorktreesModel";
import type { AgentsMe } from "./me";

export function WorktreesSettings() {
  return (
    // Each person's own worktrees, which she removes herself: not a page only the owner changes
    // (the rules on it are the owner's alone, and shown to nobody else).
    <AgentsSettingsPage scope="you" width="wide">
      {(state) => <WorktreesPage state={state} />}
    </AgentsSettingsPage>
  );
}

function WorktreesPage({ state }: { readonly state: AgentsMe }) {
  const [sizes, setSizes] = useState(false);
  const list = useApiQuery(`worktrees:${sizes}`, (signal) =>
    worktreesApi.list(sizes, signal),
  );
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<Worktree[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ReadonlyArray<WorktreeOutcome> | null>(
    null,
  );

  const all = list.data?.worktrees ?? [];
  const picked = all.filter((one) => selected.has(keyOf(one)));
  const bulk = mergedOrOrphaned(all);
  const toggle = (worktree: Worktree, on: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (on) next.add(keyOf(worktree));
      else next.delete(keyOf(worktree));
      return next;
    });

  // A remove can take a while (a computer slow to answer): the dialog closes at once, the page's
  // button says "Removing…" and takes no second press, and on the answer the removed rows go
  // from the list then, before it is read again. What was kept stays, said in the outcome.
  const remove = async (worktrees: Worktree[]) => {
    setBusy(true);
    setError(null);
    setOutcome(null);
    setAsking(null);
    try {
      const { results } = await worktreesApi.remove(
        worktrees.map(({ machineId, path }) => ({ machineId, path })),
      );
      setOutcome(results);
      setSelected(new Set());
      const gone = new Set(
        results
          .filter((one) => one.outcome === "removed")
          .map((one) => keyOf(one)),
      );
      if (list.data !== undefined && gone.size > 0) {
        list.setData({
          ...list.data,
          worktrees: list.data.worktrees.filter((one) => !gone.has(keyOf(one))),
        });
      }
      void list.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  const orphans = asking?.filter(isOrphaned).length ?? 0;
  return (
    <>
      {/* The page's own buttons, over its list: they wrap on a narrow screen. The list's
          section has the page's name, so it is not said twice. */}
      <div
        className="-mb-6 flex flex-wrap items-center justify-end gap-2"
        data-worktrees-actions
      >
        <Button
          size="sm"
          variant="ghost"
          label="Sizes"
          isLoading={sizes && list.loading}
          isDisabled={sizes}
          onClick={() => setSizes(true)}
        />
        <Button
          size="sm"
          label="Remove merged and orphaned"
          isDisabled={busy || bulk.length === 0}
          onClick={() => setAsking(bulk)}
        />
        <Button
          size="sm"
          variant="destructive"
          // Said in words, not a spinner alone: a spinner on its own does not say what is going on.
          label={
            busy
              ? "Removing…"
              : `Remove${picked.length > 0 ? ` ${picked.length}` : ""}`
          }
          isDisabled={busy || picked.length === 0}
          onClick={() => setAsking(picked)}
        />
      </div>
      <SettingsSection title="Worktrees" hideTitle>
        {list.error !== null ? (
          <SettingsError>{list.error.message}</SettingsError>
        ) : null}
        {error !== null ? <SettingsError>{error}</SettingsError> : null}
        {outcome !== null ? <OutcomeLines results={outcome} /> : null}
        {list.data === undefined ? (
          list.error === null ? (
            <SettingsEmptyRow>Loading</SettingsEmptyRow>
          ) : null
        ) : all.length === 0 ? (
          <SettingsEmptyRow>No worktrees.</SettingsEmptyRow>
        ) : (
          byMachine(all).map(({ machineId, machine, worktrees }) => (
            <MachineTable
              key={machineId}
              machine={machine}
              worktrees={worktrees}
              selected={selected}
              onToggle={toggle}
            />
          ))
        )}
        {(list.data?.unreachable ?? []).map((one) => (
          <SettingsEmptyRow key={one.machineId}>
            {one.machine}: {one.reason}
          </SettingsEmptyRow>
        ))}
      </SettingsSection>

      {/* The rules are the owner's: a member is not shown them. */}
      {list.data?.rules !== undefined && state.isOwner ? (
        <RulesSection
          state={state}
          rules={list.data.rules}
          lastRun={list.data.lastRun?.results ?? null}
          lastRunAt={list.data.lastRun?.at ?? null}
          onChanged={() => void list.reload()}
        />
      ) : null}

      <MachinesConfirm
        open={asking !== null}
        title={`Remove ${asking?.length ?? 0} worktree${asking?.length === 1 ? "" : "s"}?`}
        description={
          orphans > 0
            ? `${orphans} ha${orphans === 1 ? "s" : "ve"} no thread. Any with uncommitted changes are kept, and so are branches with commits.`
            : "Any with uncommitted changes are kept, and so are branches with commits."
        }
        confirmLabel="Remove"
        busy={busy}
        error={null}
        onConfirm={() => void remove(asking ?? [])}
        onClose={() => setAsking(null)}
      />
    </>
  );
}

function MachineTable({
  machine,
  worktrees,
  selected,
  onToggle,
}: {
  readonly machine: string;
  readonly worktrees: ReadonlyArray<Worktree>;
  readonly selected: ReadonlySet<string>;
  readonly onToggle: (worktree: Worktree, on: boolean) => void;
}) {
  const navigate = useNavigate();
  return (
    <div className="pb-2" data-worktrees-machine={machine}>
      <h3 className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground sm:px-4">
        {machine}
      </h3>
      <div className="overflow-x-auto">
        <Table aria-label={`Worktrees on ${machine}`} density="compact">
          <TableHeader>
            <TableRow isHeaderRow>
              <TableHeaderCell className="w-10">
                <span className="sr-only">Selected</span>
              </TableHeaderCell>
              <TableHeaderCell>Worktree</TableHeaderCell>
              <TableHeaderCell>Thread</TableHeaderCell>
              <TableHeaderCell>PR</TableHeaderCell>
              <TableHeaderCell className="text-right">Changes</TableHeaderCell>
              <TableHeaderCell className="text-right">Size</TableHeaderCell>
              <TableHeaderCell className="text-right">Active</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {worktrees.map((one) => (
              <TableRow key={one.path} data-worktree-row={one.path}>
                <TableCell>
                  <CheckboxInput
                    size="sm"
                    label={`Select ${one.path}`}
                    isLabelHidden
                    value={selected.has(keyOf(one))}
                    onChange={(checked) => onToggle(one, checked)}
                  />
                </TableCell>
                <TableCell className="max-w-72">
                  <div className="truncate text-foreground" title={one.path}>
                    {repositoryName(one)}
                  </div>
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {one.branch ?? "detached"}
                  </div>
                </TableCell>
                <TableCell className="max-w-56">
                  {one.thread !== null ? (
                    <Link
                      href={`/${one.thread.id}`}
                      className="block max-w-full truncate"
                      onClick={(event) => {
                        event.preventDefault();
                        void navigate({
                          to: "/$threadId",
                          params: { threadId: one.thread!.id },
                        });
                      }}
                    >
                      {one.thread.title ?? "Private thread"}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">
                      {one.threadId === null ? "None" : "Deleted"}
                    </span>
                  )}
                  {one.thread?.archivedAt != null ? (
                    <div className="text-xs text-muted-foreground">
                      Archived
                    </div>
                  ) : one.thread?.settledAt != null ? (
                    <div className="text-xs text-muted-foreground">Settled</div>
                  ) : null}
                </TableCell>
                <TableCell>
                  {one.pr !== undefined ? (
                    <Link
                      href={one.pr.url}
                      target="_blank"
                      rel="noreferrer"
                      className="whitespace-nowrap"
                    >
                      #{one.pr.number}{" "}
                      <span className="text-muted-foreground">
                        {one.pr.state}
                      </span>
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">
                  <Changes worktree={one} />
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {one.size === null ? "—" : formatBytes(one.size)}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {one.lastActivity === null
                    ? "—"
                    : formatAgo(one.lastActivity)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function Changes({ worktree }: { readonly worktree: Worktree }) {
  const parts: { text: string; strong: boolean }[] = [];
  if (worktree.inUse) parts.push({ text: "in use", strong: true });
  if (worktree.dirty > 0)
    parts.push({ text: `${worktree.dirty} uncommitted`, strong: true });
  if ((worktree.ahead ?? 0) > 0)
    parts.push({ text: `${worktree.ahead} ahead`, strong: false });
  if (parts.length === 0)
    return <span className="text-muted-foreground">—</span>;
  return (
    <>
      {parts.map((part, index) => (
        <span
          key={part.text}
          className={
            part.strong ? "text-warning-foreground" : "text-muted-foreground"
          }
        >
          {index > 0 ? ", " : ""}
          {part.text}
        </span>
      ))}
    </>
  );
}

function OutcomeLines({
  results,
}: {
  readonly results: ReadonlyArray<WorktreeOutcome>;
}) {
  const notable = results.filter((one) => one.outcome !== "removed");
  return (
    <div
      className="px-3 py-2 text-(length:--text-body-size) sm:px-4"
      data-worktrees-outcome
    >
      <p className="text-foreground">{summarize(results)}</p>
      {notable.map((one) => (
        <p
          key={keyOf(one)}
          className="truncate text-xs text-muted-foreground"
          title={one.path}
        >
          {one.path.split("/").slice(-2).join("/")}: {one.reason}
        </p>
      ))}
    </div>
  );
}

const DEFAULTS = { archivedDays: 7, idleDays: 30, keepAtMost: 20 } as const;

function RulesSection({
  state,
  rules,
  lastRun,
  lastRunAt,
  onChanged,
}: {
  readonly state: AgentsMe;
  readonly rules: WorktreeRules;
  readonly lastRun: ReadonlyArray<WorktreeOutcome> | null;
  readonly lastRunAt: number | null;
  readonly onChanged: () => void;
}) {
  const [value, setValue] = useState(rules);
  useEffect(() => setValue(rules), [rules]);
  const [saving, setSaving] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = !state.isOwner || saving;

  const save = async (change: Partial<WorktreeRules>) => {
    const next = { ...value, ...change };
    setValue(next);
    setSaving(true);
    setError(null);
    try {
      setValue(await worktreesApi.setRules(next));
    } catch (cause) {
      setValue(value);
      setError(errorMessage(cause));
    }
    setSaving(false);
  };
  const sweepNow = async () => {
    setSweeping(true);
    setError(null);
    try {
      await worktreesApi.sweep();
      onChanged();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSweeping(false);
  };

  const toggleRow = (
    title: string,
    on: boolean,
    set: (on: boolean) => Partial<WorktreeRules>,
    amount?: { value: number | null; unit: string; key: keyof typeof DEFAULTS },
  ) => (
    <SettingsRow
      title={title}
      control={
        <DisabledReason reason={state.ownerOnlyReason}>
          <div className="flex items-center gap-2">
            {amount !== undefined && amount.value !== null ? (
              <AmountInput
                value={amount.value}
                unit={amount.unit}
                label={title}
                disabled={disabled}
                onCommit={(next) => void save({ [amount.key]: next })}
              />
            ) : null}
            <Switch
              size="sm"
              label={title}
              isLabelHidden
              value={on}
              isDisabled={disabled}
              onChange={(checked) => void save(set(checked))}
            />
          </div>
        </DisabledReason>
      }
    />
  );

  return (
    <SettingsSection
      title="Clean up automatically"
      headerAction={
        <DisabledReason reason={state.ownerOnlyReason}>
          <Button
            size="sm"
            label="Clean up now"
            isLoading={sweeping}
            isDisabled={!state.isOwner}
            onClick={() => void sweepNow()}
          />
        </DisabledReason>
      }
    >
      {toggleRow("Thread deleted", value.threadDeleted, (on) => ({
        threadDeleted: on,
      }))}
      {toggleRow(
        "Archived or settled",
        value.archivedDays !== null,
        (on) => ({ archivedDays: on ? DEFAULTS.archivedDays : null }),
        { value: value.archivedDays, unit: "days", key: "archivedDays" },
      )}
      {toggleRow("Pull request merged", value.prMerged, (on) => ({
        prMerged: on,
      }))}
      {toggleRow(
        "Idle",
        value.idleDays !== null,
        (on) => ({ idleDays: on ? DEFAULTS.idleDays : null }),
        { value: value.idleDays, unit: "days", key: "idleDays" },
      )}
      {toggleRow(
        "Keep at most per machine",
        value.keepAtMost !== null,
        (on) => ({ keepAtMost: on ? DEFAULTS.keepAtMost : null }),
        { value: value.keepAtMost, unit: "", key: "keepAtMost" },
      )}
      <SettingsError>{error}</SettingsError>
      {lastRun !== null && lastRunAt !== null ? (
        <SettingsNote className="px-3 py-3 sm:px-4">
          Last run{" "}
          {formatAgo(lastRunAt) === "now"
            ? "just now"
            : `${formatAgo(lastRunAt)} ago`}
          : {summarize(lastRun)}
        </SettingsNote>
      ) : null}
      {lastRun !== null ? <RunLines results={lastRun} /> : null}
    </SettingsSection>
  );
}

function RunLines({
  results,
}: {
  readonly results: ReadonlyArray<WorktreeOutcome>;
}) {
  if (results.length === 0) return null;
  return (
    <ul className="px-3 pb-3 sm:px-4" aria-label="Last run">
      {results.map((one) => (
        <li
          key={keyOf(one)}
          className="flex gap-2 truncate text-xs text-muted-foreground"
          title={one.path}
        >
          <span className="w-14 shrink-0 text-foreground">{one.outcome}</span>
          <span className="truncate">
            {one.machine}: {one.path.split("/").slice(-2).join("/")}
            {one.reason !== "" ? `, ${one.reason}` : ""}
            {one.bytes !== undefined ? `, ${formatBytes(one.bytes)}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A whole number, saved when the field is left or Enter is pressed. */
function AmountInput({
  value,
  unit,
  label,
  disabled,
  onCommit,
}: {
  readonly value: number;
  readonly unit: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onCommit: (value: number) => void;
}) {
  return (
    <span className="flex items-center gap-1.5 text-(length:--text-body-size) text-muted-foreground">
      <NumberInput
        size="sm"
        width={72}
        label={`${label}${unit === "" ? "" : `, ${unit}`}`}
        isLabelHidden
        isIntegerOnly
        isWheelEnabled={false}
        min={1}
        max={3650}
        value={value}
        isDisabled={disabled}
        onChange={(next) => {
          if (next !== value) onCommit(next);
        }}
      />
      {unit}
    </span>
  );
}
