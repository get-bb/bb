/**
 * Agents' own: the model new threads of the signed-in person start with
 * (`users.updateDefaults`), on You > Models.
 */
import { useMemo, useState } from "react";

import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Selector, type SelectorOptionType } from "@astryxdesign/core/Selector";

import { api, errorMessage, useApiQuery } from "./api";
import { SettingsRow } from "./AgentsSettingsPage";
import type { CurrentUser } from "./me";
import { refreshAppSettings } from "../../state/appSettings";

/** A model as `models.list` offers it; see `ModelOption` in the protocol. */
export interface AccountModelOption {
  readonly id: string;
  readonly name: string;
  readonly provider?: string;
  readonly source?: "personal" | "workspace" | "deployment";
}

interface OfferedModels {
  readonly models: ReadonlyArray<AccountModelOption>;
  readonly default: string;
}

const SERVER_DEFAULT = "__server-default__";

const SOURCE_LABELS: Record<
  NonNullable<AccountModelOption["source"]>,
  string
> = {
  personal: "your sign-in",
  workspace: "your workspace's sign-in",
  deployment: "this server",
};

/** The models in the order they came, under the provider and sign-in each comes from. */
function groupModels(models: ReadonlyArray<AccountModelOption>) {
  const groups = new Map<
    string,
    { label: string; models: AccountModelOption[] }
  >();
  for (const model of models) {
    const provider = model.provider ?? "This server";
    const label =
      model.provider !== undefined && model.source !== undefined
        ? `${provider}, ${SOURCE_LABELS[model.source]}`
        : provider;
    const group = groups.get(label) ?? { label, models: [] };
    group.models.push(model);
    groups.set(label, group);
  }
  return [...groups.values()];
}

/**
 * agents: how long a new thread of the person's thinks before it answers
 * (`users.updateDefaults` with `thinking`), as BB's settings offer it: Low, Medium or High. A
 * level chosen elsewhere (a thread's composer keeps its own) is not one of these, and none of
 * the three shows chosen.
 */
const REASONING_LEVELS = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
] as const;

export function DefaultReasoningRow({
  me,
  reload,
}: {
  readonly me: CurrentUser;
  readonly reload: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server's own default when none is chosen (DEFAULT_THINKING).
  const chosen = me.defaults.thinking ?? "medium";
  const save = async (thinking: string) => {
    setSaving(true);
    setError(null);
    try {
      await api.patch<CurrentUser>("/users/me/defaults", { thinking });
      await reload();
      refreshAppSettings();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };
  return (
    <SettingsRow
      title="Reasoning"
      description="More thinks longer before it answers, and costs more. A model that does not reason ignores it."
      status={
        error === null ? null : (
          <span className="text-destructive" role="alert">
            {error}
          </span>
        )
      }
      control={
        <SegmentedControl
          label="Reasoning"
          size="sm"
          value={chosen}
          isDisabled={saving}
          onChange={(value) => {
            if (value !== chosen) void save(value);
          }}
        >
          {REASONING_LEVELS.map((level) => (
            <SegmentedControlItem
              key={level.value}
              value={level.value}
              label={level.label}
            />
          ))}
        </SegmentedControl>
      }
    />
  );
}

export function DefaultModelRow({
  me,
  reload,
}: {
  readonly me: CurrentUser;
  readonly reload: () => Promise<void>;
}) {
  const offered = useApiQuery<OfferedModels>("models", (signal) =>
    api.get("/models", { signal }),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const models = offered.data?.models ?? [];
  const groups = useMemo(() => groupModels(models), [models]);
  const chosen = me.defaults.model;
  const nameOf = (id: string) =>
    models.find((model) => model.id === id)?.name ?? id;
  const serverDefault = offered.data ? nameOf(offered.data.default) : null;
  const serverDefaultLabel =
    serverDefault === null
      ? "Server default"
      : `Server default (${serverDefault})`;
  // A choice whose sign-in has since gone is still what is saved, so it is still shown.
  const chosenIsOffered =
    chosen === null || models.some((model) => model.id === chosen);
  const options: SelectorOptionType[] = [
    { value: SERVER_DEFAULT, label: serverDefaultLabel },
    ...(!chosenIsOffered && chosen !== null
      ? [{ value: chosen, label: chosen }]
      : []),
    ...groups.map((group) => ({
      type: "section" as const,
      title: group.label,
      options: group.models.map((model) => ({
        value: model.id,
        label: model.name,
      })),
    })),
  ];

  const save = async (model: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await api.patch<CurrentUser>("/users/me/defaults", { model });
      await reload();
      // A new thread's model follows this default where none is chosen (state/appSettings.ts).
      refreshAppSettings();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(false);
  };

  return (
    <SettingsRow
      title="Default model"
      description="The model a new thread of yours starts with. You can still choose another in the thread. The server default follows what you and your workspace are signed in to."
      status={
        (error ?? offered.error?.message) ? (
          <span className="text-destructive" role="alert">
            {error ?? offered.error?.message}
          </span>
        ) : offered.data && !chosenIsOffered ? (
          "This model is no longer offered to you. New threads use the server default until you choose another."
        ) : null
      }
      control={
        <Selector
          presentation="adaptive"
          label="Default model"
          isLabelHidden
          size="sm"
          value={chosen ?? SERVER_DEFAULT}
          isDisabled={saving || offered.data === undefined}
          options={options}
          // One line, cut with an ellipsis where it is longer than the row's select.
          renderValue={(option) => (
            <span className="block truncate">
              {option.value === SERVER_DEFAULT
                ? serverDefaultLabel
                : nameOf(option.value)}
            </span>
          )}
          onChange={(value) => {
            const next = value === SERVER_DEFAULT ? null : value;
            if (next !== chosen) void save(next);
          }}
        />
      }
    />
  );
}
