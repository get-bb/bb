import { useEffect, useMemo, useRef, useState } from "react";
import { definePlugin } from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { useObserve, createContextHook } from "@get-bb/plugin-sdk/next/react";
import { limits, type ConfigurationView } from "./configuration.js";
import { Input } from "@/components/ui/input";
import {
  SettingsList,
  SettingsListItem,
  SettingsListMessage,
} from "@/components/ui/settings-section";
import {
  commitGlobalLimitDraft,
  commitHostLimitDraft,
  MAX_LIMIT_VALUE,
  type LimitDraftCommit,
} from "./limits.js";
import { isNonImeKey } from "@/lib/ime-keyboard";

type ConfigurationInput = Pick<
  ConfigurationView,
  "globalLimit" | "hostOverrides"
>;
type SaveState = "idle" | "saving" | "saved" | "error";

const GLOBAL_FIELD = "global";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function draftsFor(view: ConfigurationView): Record<string, string> {
  const drafts: Record<string, string> = {
    [GLOBAL_FIELD]: view.globalLimit === null ? "" : String(view.globalLimit),
  };
  for (const host of view.hosts) {
    drafts[host.id] = host.override === null ? "" : String(host.override);
  }
  return drafts;
}

function ConcurrencyLimitSettings() {
  const { limits } = useEntry();
  const source = useMemo(() => limits.configuration(), [limits]);
  const snapshot = useObserve(source);
  const [view, setView] = useState<ConfigurationView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const activeRef = useRef(true);
  const [previous, setPrevious] = useState<typeof snapshot>();

  function applyView(next: ConfigurationView) {
    setView(next);
    setDrafts(draftsFor(next));
  }

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);
  if (snapshot !== previous) {
    setPrevious(snapshot);
    if (saveState !== "saving") {
      if (snapshot.status === "ready") {
        applyView(snapshot.data);
        setSaveState("saved");
        setError(null);
      } else if (snapshot.status === "error") {
        setSaveState("error");
        setError(errorMessage(snapshot.error));
      }
    }
  }

  async function save(next: ConfigurationInput): Promise<void> {
    setSaveState("saving");
    setError(null);
    try {
      const saved = await limits.update(next);
      if (!activeRef.current) return;
      applyView(saved);
      setSaveState("saved");
    } catch (saveError) {
      if (!activeRef.current) return;
      setError(errorMessage(saveError));
      setSaveState("error");
    }
  }

  function changeDraft(field: string, value: string): void {
    setDrafts((current) => ({ ...current, [field]: value }));
    if (invalidField === field) setInvalidField(null);
  }

  function applyCommit(field: string, commit: LimitDraftCommit): void {
    if (commit.kind === "invalid") {
      setInvalidField(field);
      return;
    }
    if (commit.kind === "changed") void save(commit.configuration);
  }

  function commitGlobal(): void {
    if (view === null) return;
    applyCommit(
      GLOBAL_FIELD,
      commitGlobalLimitDraft(view, drafts[GLOBAL_FIELD] ?? ""),
    );
  }

  function commitHost(hostId: string): void {
    if (view === null) return;
    applyCommit(
      hostId,
      commitHostLimitDraft(view, hostId, drafts[hostId] ?? ""),
    );
  }

  if (view === null) {
    return (
      <SettingsList>
        <SettingsListMessage tone={error === null ? "muted" : "error"}>
          {error ?? "Loading limits…"}
        </SettingsListMessage>
      </SettingsList>
    );
  }

  const disabled = saveState === "saving";
  const validationMessage = `Use a whole number from 0 to ${MAX_LIMIT_VALUE}, or leave blank.`;

  return (
    <div className="w-full space-y-5">
      <SettingsList>
        <SettingsListItem
          title="Overall limit"
          description="Leave blank for no overall limit. Use 0 to pause new work."
          control={
            <Input
              aria-label="Overall thread limit"
              aria-invalid={invalidField === GLOBAL_FIELD}
              className="w-28"
              disabled={disabled}
              inputMode="numeric"
              max={MAX_LIMIT_VALUE}
              min={0}
              placeholder="Unlimited"
              step={1}
              type="number"
              value={drafts[GLOBAL_FIELD] ?? ""}
              onBlur={commitGlobal}
              onChange={(event) =>
                changeDraft(GLOBAL_FIELD, event.target.value)
              }
              onKeyDown={(event) => {
                if (isNonImeKey(event, "Enter")) event.currentTarget.blur();
              }}
            />
          }
        />
      </SettingsList>

      <SettingsList
        title="Host limits"
        description="Auto allows one thread per available processor."
      >
        {view.hosts.length === 0 ? (
          <SettingsListMessage>No hosts available.</SettingsListMessage>
        ) : (
          view.hosts.map((host) => (
            <SettingsListItem
              key={host.id}
              title={host.name}
              meta={[
                host.availableParallelism === null
                  ? host.status !== "disconnected" && "Detecting processors…"
                  : `${host.availableParallelism} processors`,
                host.status === "disconnected" && "Offline",
              ]}
              control={
                <Input
                  aria-label={`${host.name} thread limit`}
                  aria-invalid={invalidField === host.id}
                  className="w-28"
                  disabled={disabled}
                  inputMode="numeric"
                  max={MAX_LIMIT_VALUE}
                  min={0}
                  placeholder={`Auto (${host.automaticLimit})`}
                  step={1}
                  type="number"
                  value={drafts[host.id] ?? ""}
                  onBlur={() => commitHost(host.id)}
                  onChange={(event) => changeDraft(host.id, event.target.value)}
                  onKeyDown={(event) => {
                    if (isNonImeKey(event, "Enter")) event.currentTarget.blur();
                  }}
                />
              }
            />
          ))
        )}
      </SettingsList>

      <div className="flex min-h-5 justify-end" aria-live="polite">
        {invalidField !== null ? (
          <span className="text-xs text-destructive" role="alert">
            {validationMessage}
          </span>
        ) : error !== null ? (
          <span className="text-xs text-destructive" role="alert">
            {error}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground" role="status">
            {saveState === "saving" ? "Saving…" : "Saved"}
          </span>
        )}
      </div>
    </div>
  );
}

const entry = definePlugin({
  runtime: "app",
  inject: ["slots", limits],
  apply(ctx) {
    ctx.slots.register(settingsSection, {
      id: "configuration",
      component: ConcurrencyLimitSettings,
    });
  },
});
const useEntry = createContextHook<typeof entry>();
export default entry;
