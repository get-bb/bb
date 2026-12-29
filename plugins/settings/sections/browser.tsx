import { ExpandableText } from "@bb/shared-ui/expandable-text";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DESKTOP_BROWSER_IMPORT_FAILURE_COPY } from "@bb/host-daemon-contract";
import { Button } from "@bb/shared-ui/button";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  SettingsBadge,
  SettingsRow,
  SettingsRowList,
  SettingsSection,
} from "@bb/shared-ui/settings-section";
import { formatRelativeTime } from "@bb/shared-ui/lib/relative-time";
import { useObserve, useService } from "@get-bb/plugin/app";
import {
  LocalSettings,
  type BrowserImport,
  type BrowserImportOutcome,
  type BrowserImportRecords,
  type BrowserImportSource,
} from "@get-bb/plugin/bb-only";
import { BrowserImportDialog } from "./browser-import-dialog";
import { BrowserSourceIcon } from "./browser-source-icon";
import {
  formatCookieCount,
  listedSources,
  needsProfileChoice,
  presentSourceRow,
  recordFromOutcome,
  sourceAfterFailure,
  type SourceRowTone,
} from "./browser-import-wizard";

type SourcesState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; sources: BrowserImportSource[] };

const DOT_TONE_CLASS: Record<SourceRowTone, string> = {
  ready: "bg-success",
  attention: "bg-warning",
  idle: "border border-muted-foreground",
};

function markSourcesLoading(current: SourcesState): SourcesState {
  return current.status === "ready" ? current : { status: "loading" };
}

function loadImportSources(
  browserImport: BrowserImport | null,
  setState: (state: SourcesState) => void,
  setNow: (now: number) => void,
): void {
  if (browserImport === null) return;
  browserImport
    .listSources()
    .then((result) => {
      setNow(Date.now());
      setState({ status: "ready", sources: result.sources });
    })
    .catch((error: unknown) =>
      setState({
        status: "error",
        message:
          error instanceof Error
            ? error.message
            : "Could not check installed browsers.",
      }),
    );
}

const NO_RECORDS: BrowserImportRecords = {};

interface BrowserRowProps {
  source: BrowserImportSource;
  record: BrowserImportRecords[BrowserImportSource["id"]];
  now: number;
  pending: boolean;
  onImport: () => void;
  onRecheck: () => void;
}

function BrowserRow({
  source,
  record,
  now,
  pending,
  onImport,
  onRecheck,
}: BrowserRowProps) {
  const presentation = presentSourceRow(source, record);
  const actionable = presentation.action !== "none";
  return (
    <SettingsRow data-testid={`browser-import-${source.id}`}>
      <div className="group -mx-2 flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5">
        <BrowserSourceIcon source={source} className="size-7 rounded-[7px]" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {source.name}
            </span>
            {record ? (
              <SettingsBadge>
                imported {formatRelativeTime({ timestamp: record.at, now })}
              </SettingsBadge>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-subtle-foreground/75">
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5",
                presentation.tone === "attention" && "text-warning-text",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  DOT_TONE_CLASS[presentation.tone],
                )}
              />
              {presentation.status}
            </span>
            {presentation.details.map((detail) => (
              <ExpandableText
                key={detail}
                expandLabel="Show details"
                className="min-w-0"
              >
                {detail}
              </ExpandableText>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            disabled={!actionable || pending}
            onClick={presentation.action === "recheck" ? onRecheck : onImport}
          >
            {presentation.actionLabel}
          </Button>
        </div>
      </div>
    </SettingsRow>
  );
}

export default function BrowserSettings() {
  const { browserImport } = useService(LocalSettings);
  const supported = browserImport !== null;
  const [state, setState] = useState<SourcesState>({ status: "loading" });
  const records =
    useObserve(browserImport?.records.observe())?.data ?? NO_RECORDS;
  const [dialogSource, setDialogSource] = useState<BrowserImportSource | null>(
    null,
  );
  const [pendingSourceIds, setPendingSourceIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [now, setNow] = useState(() => Date.now());
  const anyPending = pendingSourceIds.size > 0;
  const refresh = () => {
    if (browserImport === null) return;
    setState(markSourcesLoading);
    loadImportSources(browserImport, setState, setNow);
  };

  useEffect(() => {
    loadImportSources(browserImport, setState, setNow);
  }, [browserImport]);

  const recordImport = (
    source: BrowserImportSource,
    profileName: string,
    outcome: BrowserImportOutcome & { ok: true },
  ) => {
    const importedAt = Date.now();
    const record = recordFromOutcome(outcome, profileName, importedAt);
    setNow(importedAt);
    const kept = browserImport?.records;
    kept?.set({
      ...kept.observe().getSnapshot().data,
      [source.id]: record,
    });
    toast.success(
      outcome.imported > 0
        ? `Imported ${formatCookieCount(outcome.imported)} from ${source.name}`
        : `No cookies were imported from ${source.name}`,
    );
  };

  const importDirectly = (source: BrowserImportSource) => {
    const profile = source.profiles[0];
    if (!profile || !browserImport?.importCookies) {
      setDialogSource(source);
      return;
    }
    setPendingSourceIds((current) => new Set(current).add(source.id));
    browserImport
      .importCookies({
        sourceId: source.id,
        sourceProfileDirectory: profile.directory,
      })
      .then((outcome) => {
        if (outcome.ok) {
          recordImport(source, profile.name, outcome);
          return;
        }
        const blocked = sourceAfterFailure(source, outcome.reason);
        if (blocked) setDialogSource(blocked);
        else
          toast.error(
            `${source.name}: ${DESKTOP_BROWSER_IMPORT_FAILURE_COPY[outcome.reason]}`,
          );
      })
      .catch(() => {
        toast.error(`Could not read ${source.name}'s cookies.`);
      })
      .finally(() => {
        setPendingSourceIds((current) => {
          const next = new Set(current);
          next.delete(source.id);
          return next;
        });
        refresh();
      });
  };

  const listed = state.status === "ready" ? listedSources(state.sources) : [];

  return (
    <>
      <SettingsSection
        title="Browsers on this machine"
        description="Bring their signed-in sessions into the bb browser so previews and agent tabs open logged in."
        action={
          supported ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={refresh}
              disabled={state.status === "loading"}
            >
              Refresh
            </Button>
          ) : undefined
        }
      >
        {!supported ? (
          <p className="text-sm text-subtle-foreground">
            Only available in the bb desktop app.
          </p>
        ) : state.status === "loading" ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : state.status === "error" ? (
          <p className="text-sm text-destructive-text">{state.message}</p>
        ) : listed.length === 0 ? (
          <p className="text-sm text-subtle-foreground">
            No supported browsers were found on this machine.
          </p>
        ) : (
          <SettingsRowList>
            {listed.map((source) => (
              <BrowserRow
                key={source.id}
                source={source}
                record={records[source.id]}
                now={now}
                pending={anyPending}
                onRecheck={refresh}
                onImport={() => {
                  if (needsProfileChoice(source)) setDialogSource(source);
                  else if (source.unavailable === undefined)
                    importDirectly(source);
                  else setDialogSource(source);
                }}
              />
            ))}
          </SettingsRowList>
        )}
      </SettingsSection>
      {supported ? (
        <p className="mt-4 text-xs text-subtle-foreground/75">
          Also from the CLI: <code>bb browser import-sources</code> and{" "}
          <code>bb browser import-cookies</code>.
        </p>
      ) : null}
      {dialogSource && browserImport ? (
        <BrowserImportDialog
          key={`${dialogSource.id}:${dialogSource.unavailable ?? "ready"}`}
          source={dialogSource}
          browserImport={browserImport}
          onClose={() => {
            setDialogSource(null);
            refresh();
          }}
          onImported={recordImport}
        />
      ) : null}
    </>
  );
}
