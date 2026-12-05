/**
 * Agents' own: the credential store of a person ("You > Credentials") or of the workspace
 * ("Workspace > Credentials", written by its owner, read by everyone here).
 * Environment variables and files put on a computer that starts empty, for a thread; a
 * person's own computer has its owner's own logins and is given none. bb box's computers are
 * all people's own, so the page says nothing stored is put anywhere here. Values are
 * write-only: no operation returns one, so the page never has one to show.
 */
import { FileTextIcon, PlusIcon, VariableIcon } from "~/lib/icons";
import { useState } from "react";

import { Button } from "@astryxdesign/core/Button";
import { ListItem } from "@astryxdesign/core/List";
import { Selector } from "@astryxdesign/core/Selector";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";

import { api, errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  AgentsSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsList,
  SettingsNote,
  SettingsSection,
} from "./AgentsSettingsPage";
import { Mark } from "./MachinesConfirm";
import { ConfirmDialogFrame } from "./PluginsConfirmDialog";
import { TaskDialog } from "./settingsDialog";
import type { AgentsMe } from "./me";
import { usePeople } from "./people/store";

export type CredentialsScope = "personal" | "workspace";
type Inject = "always" | "ask";
type Kind = "env" | "file";

/** An item as every operation gives it: what it is called and when it is used, never its value. */
interface CredentialItem {
  readonly id: string;
  readonly kind: Kind;
  readonly name?: string;
  readonly path?: string;
  readonly label?: string;
  readonly inject: Inject;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly createdBy: string;
}

interface Holder {
  readonly scope: CredentialsScope;
}

const INJECT_LABELS: Record<Inject, string> = {
  always: "Always",
  ask: "Ask first",
};
const INJECT_HELP: Record<Inject, string> = {
  always: "On every computer that starts empty, with no question.",
  ask: "The thread's owner is asked before a thread may use it.",
};

const day = (at: number) =>
  new Date(at).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

const titleOf = (item: CredentialItem) =>
  (item.kind === "env" ? item.name : item.path) ?? item.id;

function InjectSelect({
  value,
  onChange,
  label,
  isLabelHidden = true,
  description,
  disabled = false,
  size = "sm",
}: {
  readonly value: Inject;
  readonly onChange: (next: Inject) => void;
  readonly label: string;
  readonly isLabelHidden?: boolean;
  readonly description?: string;
  readonly disabled?: boolean;
  /** `sm` in a list row, `md` in a form. */
  readonly size?: "sm" | "md";
}) {
  return (
    <Selector
      presentation="adaptive"
      size={size}
      variant={size === "sm" ? "secondary" : "input"}
      label={label}
      isLabelHidden={isLabelHidden}
      {...(description === undefined ? {} : { description })}
      value={value}
      isDisabled={disabled}
      options={(["always", "ask"] as const).map((inject) => ({
        value: inject,
        label: INJECT_LABELS[inject],
      }))}
      onChange={(next) => {
        if ((next === "always" || next === "ask") && next !== value)
          onChange(next);
      }}
    />
  );
}

/** Add an environment variable or a file. What is typed is sent once and not kept in the page. */
function AddCredentialDialog({
  kind,
  holder,
  onClose,
  onDone,
}: {
  readonly kind: Kind;
  readonly holder: Holder;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [inject, setInject] = useState<Inject>("always");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSave = name.trim().length > 0 && value.length > 0 && !saving;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.put<{ item: CredentialItem }>(
        "/credentials",
        kind === "env"
          ? { ...holder, kind, name: name.trim(), value, inject }
          : { ...holder, kind, path: name.trim(), content: value, inject },
      );
      onDone();
    } catch (cause) {
      setError(errorMessage(cause));
      setSaving(false);
    }
  };

  return (
    <TaskDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      title={kind === "env" ? "Add an environment variable" : "Add a file"}
      subtitle={`${
        kind === "env"
          ? "Set for every command a thread runs on a computer that starts empty."
          : "Written into the home directory of a computer that starts empty, before a thread first uses it."
      } Once saved it cannot be read back, only replaced or removed.`}
      onSubmit={() => {
        if (canSave) void save();
      }}
      footer={
        <>
          <Button
            variant="ghost"
            label="Cancel"
            isDisabled={saving}
            onClick={onClose}
          />
          <Button
            type="submit"
            variant="primary"
            label={kind === "env" ? "Add variable" : "Add file"}
            isLoading={saving}
            isDisabled={!canSave}
          />
        </>
      }
    >
      <TextInput
        label={kind === "env" ? "Name" : "Path"}
        hasAutoFocus
        autoComplete="off"
        hasSpellCheck={false}
        controlClassName="font-mono"
        placeholder={kind === "env" ? "NPM_TOKEN" : "~/.npmrc"}
        {...(kind === "file"
          ? { description: "Under the home directory, written from ~/." }
          : {})}
        value={name}
        onChange={setName}
      />
      {kind === "env" ? (
        <TextInput
          type="password"
          label="Value"
          autoComplete="off"
          hasSpellCheck={false}
          placeholder="Paste the value"
          value={value}
          onChange={setValue}
        />
      ) : (
        <TextArea
          label="Contents"
          autoComplete="off"
          hasSpellCheck={false}
          rows={5}
          controlClassName="font-mono"
          placeholder="Paste the file's contents"
          value={value}
          onChange={setValue}
        />
      )}
      <InjectSelect
        size="md"
        label="When it is used"
        isLabelHidden={false}
        description={INJECT_HELP[inject]}
        value={inject}
        onChange={setInject}
      />
      {error ? (
        <p
          role="alert"
          className="text-(length:--text-body-size) text-destructive-foreground"
        >
          {error}
        </p>
      ) : null}
    </TaskDialog>
  );
}

function CredentialRow({
  item,
  addedBy,
  disabledReason,
  onInject,
  onRemove,
}: {
  readonly item: CredentialItem;
  readonly addedBy: string | null;
  readonly disabledReason: string | null;
  readonly onInject: (inject: Inject) => Promise<void>;
  readonly onRemove: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const title = titleOf(item);
  return (
    <ListItem
      data-agents-credential={title}
      startContent={
        item.kind === "env" ? (
          <VariableIcon aria-hidden className="size-4 text-icon-muted" />
        ) : (
          <FileTextIcon aria-hidden className="size-4 text-icon-muted" />
        )
      }
      label={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate font-mono font-medium">{title}</span>
          <Mark variant="neutral">
            {item.kind === "env" ? "Environment variable" : "File"}
          </Mark>
        </span>
      }
      description={`Added ${day(item.createdAt)}${addedBy !== null ? ` by ${addedBy}` : ""}${
        item.updatedAt > item.createdAt + 1000
          ? `, changed ${day(item.updatedAt)}`
          : ""
      }. Value hidden.`}
      endContent={
        <span className="flex shrink-0 items-center gap-1">
          <DisabledReason reason={disabledReason}>
            <InjectSelect
              label={`When ${title} is used`}
              value={item.inject}
              disabled={disabledReason !== null || saving}
              onChange={(inject) => {
                setSaving(true);
                void onInject(inject).finally(() => setSaving(false));
              }}
            />
          </DisabledReason>
          <DisabledReason reason={disabledReason}>
            <Button
              size="sm"
              variant="ghost"
              label={`Remove ${title}`}
              isDisabled={disabledReason !== null}
              onClick={onRemove}
            >
              Remove
            </Button>
          </DisabledReason>
        </span>
      }
    />
  );
}

function Store({
  scope,
  state,
}: {
  readonly scope: CredentialsScope;
  readonly state: AgentsMe;
}) {
  const { members } = usePeople();
  const holder: Holder = { scope };
  const disabledReason = scope === "workspace" ? state.ownerOnlyReason : null;

  const store = useApiQuery<{ items: CredentialItem[] }>(
    `credentials:${scope}`,
    (signal) => api.get("/credentials", { query: { ...holder }, signal }),
  );
  const [adding, setAdding] = useState<Kind | null>(null);
  const [removing, setRemoving] = useState<CredentialItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const items = store.data?.items ?? [];
  const nameOfMember = (id: string) =>
    scope === "workspace"
      ? (members.find((member) => member.id === id)?.name ?? null)
      : null;

  const setInject = async (item: CredentialItem, inject: Inject) => {
    setError(null);
    try {
      await api.post(`/credentials/${encodeURIComponent(item.id)}/inject`, {
        ...holder,
        inject,
      });
    } catch (cause) {
      setError(errorMessage(cause));
    }
    await store.reload();
  };

  const remove = async (item: CredentialItem) => {
    setBusy(true);
    setRemoveError(null);
    try {
      await api.delete(`/credentials/${encodeURIComponent(item.id)}`, {
        query: { ...holder },
      });
      setRemoving(null);
      await store.reload();
    } catch (cause) {
      setRemoveError(errorMessage(cause));
    }
    setBusy(false);
  };

  return (
    <>
      <SettingsNote>
        {scope === "personal"
          ? "Environment variables and files kept here are put on a computer that starts empty, for your threads."
          : "Environment variables and files kept here are put on a computer that starts empty, for everyone's threads."}{" "}
        There is none here: threads work on people's own computers, which have
        their owners' own logins, so nothing kept here is put on them. Their
        values are masked in command output and in what the agent reads. A value
        is write-only: once saved it is never shown again, here or anywhere, and
        can only be replaced by adding it again under the same name.
      </SettingsNote>

      <SettingsSection
        title="Stored credentials"
        headerAction={
          <div className="flex items-center gap-2">
            <DisabledReason reason={disabledReason}>
              <Button
                size="sm"
                label="Add variable"
                icon={<PlusIcon className="size-4" />}
                isDisabled={disabledReason !== null}
                onClick={() => setAdding("env")}
              />
            </DisabledReason>
            <DisabledReason reason={disabledReason}>
              <Button
                size="sm"
                label="Add file"
                icon={<PlusIcon className="size-4" />}
                isDisabled={disabledReason !== null}
                onClick={() => setAdding("file")}
              />
            </DisabledReason>
          </div>
        }
      >
        <SettingsError>{store.error?.message ?? error}</SettingsError>
        {store.data === undefined ? (
          store.error ? null : (
            <SettingsEmptyRow>Loading</SettingsEmptyRow>
          )
        ) : items.length === 0 ? (
          <SettingsEmptyRow>
            {scope === "personal"
              ? "Nothing stored. Add a variable such as NPM_TOKEN, or a file such as ~/.npmrc."
              : "Nothing stored for the workspace."}
          </SettingsEmptyRow>
        ) : (
          <SettingsList>
            {items.map((item) => (
              <CredentialRow
                key={item.id}
                item={item}
                addedBy={nameOfMember(item.createdBy)}
                disabledReason={disabledReason}
                onInject={(inject) => setInject(item, inject)}
                onRemove={() => {
                  setRemoveError(null);
                  setRemoving(item);
                }}
              />
            ))}
          </SettingsList>
        )}
      </SettingsSection>

      {adding !== null ? (
        <AddCredentialDialog
          kind={adding}
          holder={holder}
          onClose={() => setAdding(null)}
          onDone={() => {
            setAdding(null);
            void store.reload();
          }}
        />
      ) : null}

      <ConfirmDialogFrame
        open={removing !== null}
        title={`Remove ${removing ? titleOf(removing) : ""}?`}
        description={`${
          removing?.kind === "file"
            ? "The stored file is deleted and is not written to a computer from now on."
            : "The stored value is deleted and is not set on a computer from now on."
        } It cannot be recovered: to use it again you add it again.`}
        action="Remove"
        busy={busy}
        error={removeError}
        onAction={() => {
          if (removing !== null) void remove(removing);
        }}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}

export function CredentialsPage({
  scope,
}: {
  readonly scope: CredentialsScope;
}) {
  return (
    <AgentsSettingsPage
      scope={scope === "personal" ? "you" : "workspace"}
      yours="Your own credentials are yours to change, on Credentials under You."
    >
      {(state) => <Store key={scope} scope={scope} state={state} />}
    </AgentsSettingsPage>
  );
}
