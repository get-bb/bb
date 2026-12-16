import { ExpandableText } from "@bb/shared-ui/expandable-text";
import { usePluginEnabledMutation } from "@/components/plugin/usePluginEnabledMutation";
import { useId, useState, type FocusEvent, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PluginSettingsSections } from "@/components/plugin/PluginSettingsSections";
import { Button } from "@bb/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import { Textarea } from "@bb/shared-ui/textarea";
import { Link } from "react-router-dom";
import { SettingsWithControl } from "@bb/shared-ui/settings-section";
import { getPluginDetailRoutePath } from "@/lib/route-paths";
import { Skeleton } from "@bb/shared-ui/skeleton";
import { Switch } from "@bb/shared-ui/switch";
import {
  ResourceDetailConfigurationSection,
  ResourceDetailStack,
} from "@bb/shared-ui/resource-list";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import { PluginNameTagSlot } from "@/components/plugin/management/PluginNameTag";
import { splitPluginDisplayName } from "@bb/domain/plugin-display-name";
import { applyPluginSettingsView } from "@/hooks/cache-owners/plugin-cache-owner";
import {
  usePluginList,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import {
  updatePluginSettings,
  usePluginSettingsView,
  type PluginSettingFieldDescriptor,
} from "@/hooks/queries/plugin-management-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { arePluginSettingsAvailable } from "@/lib/plugin-settings-availability";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { useUrlAnchorClickHandler } from "@/lib/url-open-routing";
import type { PluginSettingExperimentalLink } from "@bb/server-contract";
import { PluginMachineServerAccessNotice } from "@/components/machines/MachineServerAccessNotice";
import { invalidateMachineProviders } from "@/hooks/cache-owners/system-cache-effects";
import {
  SETTINGS_DROPDOWN_CONTENT_CLASS,
  SETTINGS_DROPDOWN_TRIGGER_CLASS,
} from "@/components/settings/settings-dropdown";

const MULTILINE_MIN_ROWS = 6;
const MULTILINE_MAX_ROWS = 24;
const INVALID_NUMBER_DRAFT = Symbol();
const MULTILINE_TEXTAREA_CLASS =
  "max-h-96 min-h-32 w-full resize-y overflow-y-auto font-mono text-xs field-sizing-content";
function multilineRows(value: string): number {
  let rows = 2;
  for (let start = 0; rows < MULTILINE_MAX_ROWS;) {
    const end = value.indexOf("\n", start);
    if (end === -1) break;
    rows += 1;
    start = end + 1;
  }
  return Math.max(MULTILINE_MIN_ROWS, rows);
}

function isMultilineSetting(descriptor: PluginSettingFieldDescriptor): boolean {
  return (
    descriptor.type === "string" &&
    descriptor.experimental_multiline === true &&
    descriptor.secret !== true
  );
}

function PluginSettingLink({ link }: { link: PluginSettingExperimentalLink }) {
  const handleClick = useUrlAnchorClickHandler(link.url);
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={handleClick}
      className="break-words text-subtle-foreground underline underline-offset-2 [overflow-wrap:anywhere]"
    >
      {link.label ?? link.url}
    </a>
  );
}

function settingDescription(
  descriptor: PluginSettingFieldDescriptor,
): ReactNode {
  if (
    descriptor.description === undefined &&
    descriptor.experimental_link === undefined
  ) {
    return undefined;
  }
  return (
    <>
      {descriptor.description !== undefined ? (
        <span>{descriptor.description}</span>
      ) : null}
      {descriptor.experimental_link ? (
        <span
          className={
            descriptor.description !== undefined ? "mt-0.5 block" : "block"
          }
        >
          <PluginSettingLink link={descriptor.experimental_link} />
        </span>
      ) : null}
    </>
  );
}

interface SettingOptionPickerProps {
  ariaDescribedBy: string | undefined;
  ariaInvalid: boolean;
  ariaLabel: string;
  onSelect: (value: string) => void;
  options: readonly { label: string; value: string }[];
  valueLabel: string;
}

function SettingOptionPicker({
  ariaDescribedBy,
  ariaInvalid,
  ariaLabel,
  onSelect,
  options,
  valueLabel,
}: SettingOptionPickerProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={SETTINGS_DROPDOWN_TRIGGER_CLASS}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
        >
          <span className="min-w-0 truncate">{valueLabel}</span>
          <Icon name="ChevronDown" className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={SETTINGS_DROPDOWN_CONTENT_CLASS}
      >
        {options.map((option) => (
          <DropdownMenuItem
            key={option.value}
            onSelect={() => onSelect(option.value)}
          >
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface PluginSettingFieldProps {
  ariaDescribedBy: string | undefined;
  ariaInvalid: boolean;
  descriptor: PluginSettingFieldDescriptor;
  draft: string | boolean;
  onBlur: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onChange: (value: string | boolean) => void;
  storedValue: unknown;
}

function PluginSettingField({
  ariaDescribedBy,
  ariaInvalid,
  descriptor,
  draft,
  onBlur,
  onChange,
  storedValue,
}: PluginSettingFieldProps) {
  const projects = useSidebarNavigation({
    enabled: descriptor.type === "project",
  });

  if (descriptor.type === "boolean") {
    const checked =
      typeof draft === "boolean"
        ? draft
        : typeof storedValue === "boolean"
          ? storedValue
          : false;
    return (
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        aria-label={descriptor.label}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
      />
    );
  }

  if (descriptor.type === "select") {
    const value =
      typeof draft === "string"
        ? draft
        : typeof storedValue === "string"
          ? storedValue
          : "";
    return (
      <SettingOptionPicker
        ariaDescribedBy={ariaDescribedBy}
        ariaInvalid={ariaInvalid}
        ariaLabel={descriptor.label}
        valueLabel={
          value.length > 0
            ? (descriptor.experimental_optionLabels?.[value] ?? value)
            : "Select…"
        }
        options={descriptor.options.map((option) => ({
          label: descriptor.experimental_optionLabels?.[option] ?? option,
          value: option,
        }))}
        onSelect={onChange}
      />
    );
  }

  if (descriptor.type === "project") {
    const value =
      typeof draft === "string"
        ? draft
        : typeof storedValue === "string"
          ? storedValue
          : "";
    const navigation = projects.data;
    const options = navigation
      ? [
          {
            label: navigation.personalProject.name,
            value: navigation.personalProject.id,
          },
          ...navigation.projects.map((project) => ({
            label: project.name,
            value: project.id,
          })),
        ]
      : [];
    const valueLabel =
      options.find((option) => option.value === value)?.label ??
      (value.length > 0 ? value : "Select a project…");
    return (
      <SettingOptionPicker
        ariaDescribedBy={ariaDescribedBy}
        ariaInvalid={ariaInvalid}
        ariaLabel={descriptor.label}
        valueLabel={valueLabel}
        options={options}
        onSelect={onChange}
      />
    );
  }

  if (descriptor.type === "number") {
    const value =
      typeof draft === "string"
        ? draft
        : typeof storedValue === "number"
          ? String(storedValue)
          : "";
    return (
      <Input
        type="number"
        inputMode="decimal"
        step="any"
        value={value}
        aria-label={descriptor.label}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        className="h-7 w-full text-xs @min-[36rem]/settings:w-64"
      />
    );
  }

  const isSecret = descriptor.secret === true;
  const secretIsSet =
    isSecret &&
    typeof storedValue === "object" &&
    storedValue !== null &&
    "set" in storedValue &&
    storedValue.set === true;
  const value =
    typeof draft === "string"
      ? draft
      : !isSecret && typeof storedValue === "string"
        ? storedValue
        : "";
  if (isMultilineSetting(descriptor)) {
    return (
      <Textarea
        value={value}
        aria-label={descriptor.label}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        rows={multilineRows(value)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        className={MULTILINE_TEXTAREA_CLASS}
      />
    );
  }
  return (
    <Input
      type={isSecret ? "password" : "text"}
      value={value}
      aria-label={descriptor.label}
      aria-describedby={ariaDescribedBy}
      aria-invalid={ariaInvalid}
      placeholder={isSecret ? (secretIsSet ? "[set]" : "[not set]") : undefined}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      className="h-7 w-full text-xs @min-[36rem]/settings:w-64"
    />
  );
}

function initialSettingDraft(
  descriptor: PluginSettingFieldDescriptor,
  storedValue: unknown,
): string | boolean {
  if (descriptor.type === "boolean") {
    return typeof storedValue === "boolean" ? storedValue : false;
  }
  if (descriptor.type === "number") {
    return typeof storedValue === "number" ? String(storedValue) : "";
  }
  if (descriptor.type === "string" && descriptor.secret === true) return "";
  return typeof storedValue === "string" ? storedValue : "";
}

interface AutosavingPluginSettingProps {
  descriptor: PluginSettingFieldDescriptor;
  pluginId: string;
  settingKey: string;
  storedValue: unknown;
}

function AutosavingPluginSetting({
  descriptor,
  pluginId,
  settingKey,
  storedValue,
}: AutosavingPluginSettingProps) {
  const queryClient = useQueryClient();
  const messageId = useId();
  const savesOnChange =
    descriptor.type !== "string" && descriptor.type !== "number";
  const initialDraft = initialSettingDraft(descriptor, storedValue);
  const [draftState, setDraftState] = useState({
    value: initialDraft,
    hasNewerDraft: false,
  });
  const draft = draftState.value;
  const save = useMutation({
    scope: { id: `plugin-setting:${pluginId}:${settingKey}` },
    mutationFn: (value: string | boolean | typeof INVALID_NUMBER_DRAFT) => {
      if (value === INVALID_NUMBER_DRAFT)
        throw new Error("Enter a finite number");
      let settingValue: string | number | boolean | null = value;
      if (descriptor.type === "number") {
        const trimmed = typeof value === "string" ? value.trim() : "";
        const parsed = Number(trimmed);
        if (trimmed.length > 0 && !Number.isFinite(parsed)) {
          throw new Error("Enter a finite number");
        }
        settingValue = trimmed.length === 0 ? null : parsed;
      }
      return updatePluginSettings(fetch, pluginId, {
        [settingKey]: settingValue,
      });
    },
    onSuccess: (view) => {
      applyPluginSettingsView({ queryClient, pluginId, view });
      void invalidateMachineProviders({ queryClient });
    },
  });

  const syncInputs = {
    hasNewerDraft: draftState.hasNewerDraft,
    initialDraft,
    isError: save.isError,
    isPending: save.isPending,
  };
  const [syncedInputs, setSyncedInputs] = useState(syncInputs);
  if (
    syncedInputs.hasNewerDraft !== syncInputs.hasNewerDraft ||
    syncedInputs.initialDraft !== syncInputs.initialDraft ||
    syncedInputs.isError !== syncInputs.isError ||
    syncedInputs.isPending !== syncInputs.isPending
  ) {
    setSyncedInputs(syncInputs);
    if (
      !draftState.hasNewerDraft &&
      !save.isPending &&
      (!save.isError || savesOnChange)
    ) {
      const value =
        save.isSuccess && syncedInputs.initialDraft === initialDraft
          ? initialSettingDraft(descriptor, save.data.values[settingKey])
          : initialDraft;
      setDraftState({ value, hasNewerDraft: false });
    }
  }

  function changeDraft(value: string | boolean): void {
    setDraftState({
      value,
      hasNewerDraft: !savesOnChange,
    });
    if (!save.isPending) save.reset();
    if (savesOnChange) {
      save.mutate(value);
    }
  }

  function saveDraft(
    event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>,
  ): void {
    if (descriptor.type !== "string" && descriptor.type !== "number") return;
    if (descriptor.type === "number" && event.currentTarget.validity.badInput) {
      setDraftState({ value: initialDraft, hasNewerDraft: false });
      save.mutate(INVALID_NUMBER_DRAFT);
      return;
    }
    if (descriptor.type === "number") {
      const trimmed = typeof draft === "string" ? draft.trim() : "";
      const parsed = Number(trimmed);
      if (
        (trimmed.length === 0 && storedValue === undefined) ||
        (trimmed.length > 0 && parsed === storedValue && !save.isPending)
      ) {
        setDraftState({ value: draft, hasNewerDraft: false });
        return;
      }
    }
    if (
      (draft === storedValue && !save.isPending) ||
      (descriptor.type === "string" &&
        descriptor.secret === true &&
        draft === "")
    ) {
      setDraftState({ value: draft, hasNewerDraft: false });
      return;
    }
    setDraftState({ value: draft, hasNewerDraft: false });
    save.mutate(draft);
  }

  const saveError = save.isError
    ? getMutationErrorMessage({
        error: save.error,
        fallbackMessage: "Could not save this setting",
      })
    : null;
  const description = settingDescription(descriptor);
  return (
    <SettingsWithControl
      label={descriptor.label}
      labelBadge={
        descriptor.type === "string" && descriptor.secret === true
          ? "secret"
          : undefined
      }
      controlPlacement={
        descriptor.type === "boolean"
          ? "trailing"
          : isMultilineSetting(descriptor)
            ? "below"
            : "inline"
      }
      {...(description !== undefined ? { description } : {})}
    >
      <div className="space-y-1">
        <PluginSettingField
          ariaDescribedBy={saveError !== null ? messageId : undefined}
          ariaInvalid={saveError !== null}
          descriptor={descriptor}
          storedValue={storedValue}
          draft={draft}
          onBlur={saveDraft}
          onChange={changeDraft}
        />
        {saveError !== null ? (
          <p id={messageId} className="text-xs text-destructive" role="alert">
            {saveError}
          </p>
        ) : null}
      </div>
    </SettingsWithControl>
  );
}

export function PluginSettingsForm({ pluginId }: { pluginId: string }) {
  const viewQuery = usePluginSettingsView(pluginId, { enabled: true });
  const view = viewQuery.data ?? null;
  if (viewQuery.isPending) return <PluginSettingsFieldsSkeleton />;
  if (view === null || Object.keys(view.schema).length === 0) return null;

  return (
    <div className="space-y-4">
      {Object.entries(view.schema).map(([key, descriptor]) => (
        <AutosavingPluginSetting
          key={key}
          descriptor={descriptor}
          pluginId={pluginId}
          settingKey={key}
          storedValue={view.values[key]}
        />
      ))}
    </div>
  );
}

function PluginSettingsFieldSkeleton() {
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex h-5 items-center">
        <Skeleton className="h-3.5 w-40 max-w-[60%]" />
      </div>
      <div className="flex h-4 items-center">
        <Skeleton className="h-3 w-72 max-w-full" />
      </div>
    </div>
  );
}

function PluginSettingsFieldsSkeleton() {
  return (
    <div className="space-y-4" role="status" aria-busy="true">
      <span className="sr-only">Loading plugin settings…</span>
      <PluginSettingsFieldSkeleton />
      <PluginSettingsFieldSkeleton />
    </div>
  );
}

function PluginSettingsPageSkeleton() {
  return (
    <div
      className="mx-auto w-full max-w-3xl"
      data-testid="plugin-settings-skeleton"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">Loading plugin settings…</span>
      <div aria-hidden>
        <div className="mb-3 flex h-7 items-center">
          <Skeleton className="h-3 w-24" />
        </div>
        <header className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <Skeleton className="size-9 shrink-0" />
            <div className="min-w-0">
              <div className="flex h-7 items-center">
                <Skeleton className="h-4 w-44 max-w-full" />
              </div>
              <div className="flex h-4 items-center">
                <Skeleton className="h-3 w-80 max-w-full" />
              </div>
            </div>
          </div>
          <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
        </header>
        <ResourceDetailStack className="mt-6">
          <ResourceDetailConfigurationSection
            label={<Skeleton className="h-3.5 w-24" />}
          >
            <div className="rounded-lg border border-border bg-card px-4 py-3.5">
              <div className="space-y-4">
                <PluginSettingsFieldSkeleton />
                <PluginSettingsFieldSkeleton />
              </div>
            </div>
          </ResourceDetailConfigurationSection>
        </ResourceDetailStack>
      </div>
    </div>
  );
}

export function PluginSettingsPage({
  pluginId,
  onBackToDetails,
}: {
  pluginId: string;
  onBackToDetails?: () => void;
}) {
  const listQuery = usePluginList({ enabled: true });
  const plugin =
    listQuery.data?.plugins.find(
      (entry: PluginListItem) => entry.id === pluginId,
    ) ?? null;
  if (listQuery.data === undefined && !listQuery.isError) {
    return <PluginSettingsPageSkeleton />;
  }
  if (listQuery.data === undefined && listQuery.isError) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Could not load plugin settings.
      </p>
    );
  }
  if (plugin === null) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        This plugin is not installed.
      </p>
    );
  }
  return (
    <PluginSettingsContent
      key={plugin.id}
      plugin={plugin}
      onBackToDetails={onBackToDetails}
    />
  );
}

function PluginSettingsDetailsLink({
  pluginId,
  onBackToDetails,
}: {
  pluginId: string;
  onBackToDetails?: () => void;
}) {
  const content = (
    <>
      <Icon name="ChevronLeft" className="size-3.5" aria-hidden />
      Plugin details
    </>
  );
  const className =
    "-ml-2 mb-3 h-7 gap-1 px-2 text-xs font-normal text-muted-foreground hover:text-foreground";
  return onBackToDetails ? (
    <Button
      variant="ghost"
      size="sm"
      className={className}
      onClick={onBackToDetails}
    >
      {content}
    </Button>
  ) : (
    <Button variant="ghost" size="sm" className={className} asChild>
      <Link to={getPluginDetailRoutePath({ pluginId, view: "installed" })}>
        {content}
      </Link>
    </Button>
  );
}

function PluginSettingsContent({
  plugin,
  onBackToDetails,
}: {
  plugin: PluginListItem;
  onBackToDetails?: () => void;
}) {
  const queryClient = useQueryClient();
  const settingsSections = usePluginSlotKind("settingsSections");
  const { toggle, enabled } = usePluginEnabledMutation(plugin, () =>
    invalidateMachineProviders({ queryClient }),
  );
  const hasAvailableSettings =
    plugin.hasSettings ||
    settingsSections.some((section) => section.pluginId === plugin.id);
  const title = splitPluginDisplayName(plugin.name ?? plugin.id);
  return (
    <div className="mx-auto w-full max-w-3xl">
      <PluginSettingsDetailsLink
        pluginId={plugin.id}
        onBackToDetails={onBackToDetails}
      />
      <header className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="size-9 shrink-0">
            <PluginIcon
              pluginId={plugin.id}
              icon={plugin.icon}
              className="size-full"
            />
          </div>
          <div className="min-w-0">
            <h1 className="flex min-w-0 items-center gap-2 text-lg font-semibold text-foreground">
              <span className="min-w-0 truncate">{title.name}</span>
              {title.tag ? <PluginNameTagSlot tag={title.tag} /> : null}
            </h1>
            {plugin.description ? (
              <ExpandableText className="text-xs text-subtle-foreground">
                {plugin.description}
              </ExpandableText>
            ) : null}
          </div>
        </div>
        <Switch
          className="mr-[17px] mt-1"
          checked={enabled}
          disabled={toggle.isPending}
          onCheckedChange={(next) => toggle.mutate(next)}
          aria-label={`${enabled ? "Disable" : "Enable"} ${plugin.id}`}
        />
      </header>
      <ResourceDetailStack className="mt-6">
        {enabled && plugin.enabled ? (
          <PluginMachineServerAccessNotice pluginId={plugin.id} />
        ) : null}
        {enabled && plugin.enabled && hasAvailableSettings ? (
          <ResourceDetailConfigurationSection label="Configuration">
            <PluginSettingsDetail plugin={plugin} />
          </ResourceDetailConfigurationSection>
        ) : null}
      </ResourceDetailStack>
    </div>
  );
}

export function PluginSettingsDetail({ plugin }: { plugin: PluginListItem }) {
  const settingsSections = usePluginSlotKind("settingsSections");
  const hasSettingsSections = settingsSections.some(
    (section) => section.pluginId === plugin.id,
  );
  const settingsAvailable = arePluginSettingsAvailable(plugin);
  if (!plugin.hasSettings && !hasSettingsSections) return null;

  return (
    <div className="space-y-6" data-testid={`plugin-detail-${plugin.id}`}>
      {plugin.hasSettings || !settingsAvailable ? (
        <div className="rounded-lg border border-border bg-card px-4 py-3.5">
          {settingsAvailable ? (
            <PluginSettingsForm key={plugin.id} pluginId={plugin.id} />
          ) : (
            <p className="text-xs text-muted-foreground">
              {plugin.enabled
                ? `Settings are unavailable while the plugin is ${plugin.status}.`
                : "Enable this plugin to edit its settings."}
            </p>
          )}
        </div>
      ) : null}
      {settingsAvailable ? (
        <PluginSettingsSections pluginId={plugin.id} />
      ) : null}
    </div>
  );
}
