/**
 * Do Code's own: the two Tools pages. Every tool the agent has, grouped by where it comes
 * from, each with Off, Allow, Ask first or Never (the approvals plugin's rules).
 *
 * - "Workspace → Tools" sets the workspace's rules, and the owner may lock a row so that
 *   people's own rules are not used for it. A member reads.
 * - "You → Tools" sets a person's own rules for the threads they own, beside the workspace's.
 *   The workspace is the ceiling: a person can make a tool ask, or switch it off, and cannot
 *   loosen what the workspace set.
 *
 * What a row offers and why is worked out in `ToolsModel.ts`.
 */
import { Selector } from "@astryxdesign/core/Selector";
import { ToggleButton } from "@astryxdesign/core/ToggleButton";
import { LockIcon, LockOpenIcon } from "~/lib/icons";
import { useState } from "react";

import { api, errorMessage, useApiQuery } from "./api";
import {
  DisabledReason,
  DoCodeSettingsPage,
  SettingsEmptyRow,
  SettingsError,
  SettingsNote,
  SettingsRow,
  SettingsSection,
} from "./DoCodeSettingsPage";
import {
  RULE_LABELS,
  followsSummary,
  personalChoices,
  personalRuleToSave,
  personalSummary,
  toolSections,
  workspaceChoices,
  workspaceSummary,
  type RuleChoices,
  type RulesState,
  type ToolRow,
  type ToolRule,
  type ToolsList,
} from "./ToolsModel";
import { type DoCodeMe } from "./me";

type Scope = "workspace" | "personal";

interface ToolsAnswer {
  readonly list: ToolsList;
  readonly workspace: RulesState;
  readonly personal: RulesState | null;
}

const isRule = (value: unknown): value is ToolRule =>
  value === "off" || value === "allow" || value === "ask" || value === "deny";

export function WorkspaceToolsSettings() {
  return (
    <DoCodeSettingsPage
      scope="workspace"
      yours="Your own approval rules are yours to change, on Tools under You."
    >
      {(state) => <ToolsPage scope="workspace" state={state} />}
    </DoCodeSettingsPage>
  );
}

export function ToolsSettings() {
  return (
    <DoCodeSettingsPage>
      {(state) => <ToolsPage scope="personal" state={state} />}
    </DoCodeSettingsPage>
  );
}

function ToolsPage({
  scope,
  state,
}: {
  readonly scope: Scope;
  readonly state: DoCodeMe;
}) {
  const { isOwner, ownerOnlyReason } = state;
  const answer = useApiQuery<ToolsAnswer>(`tools:${scope}`, async (signal) => {
    const [list, rules, own] = await Promise.all([
      api.get<ToolsList>("/tools", { signal }),
      api.get<RulesState>("/approvals/rules", { signal }),
      scope === "personal"
        ? api.get<RulesState>("/approvals/rules", {
            query: { scope: "personal" },
            signal,
          })
        : null,
    ]);
    return { list, workspace: rules, personal: own };
  });
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** One write, then the page reads again: rows that share a rule change together. */
  const save = async (subject: string, body: Record<string, unknown>) => {
    setSaving(subject);
    setError(null);
    try {
      await api.put<RulesState>(
        "/approvals/rules",
        scope === "personal" ? { scope: "personal", ...body } : body,
      );
      await answer.reload();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setSaving(null);
  };

  const value = answer.data;
  const sections =
    value === undefined
      ? []
      : toolSections(value.list, value.workspace, value.personal, {
          machines: scope === "workspace",
        });

  const row = (item: ToolRow) => {
    const choices: RuleChoices =
      scope === "workspace"
        ? workspaceChoices(item, ownerOnlyReason)
        : personalChoices(item);
    const follows = followsSummary(item, scope);
    const shown = (rule: ToolRule) =>
      choices.choices.find((choice) => choice.rule === rule)?.label ??
      RULE_LABELS[rule];
    return (
      <SettingsRow
        key={`${item.kind}:${item.name}`}
        data-docode-tool={item.name}
        data-docode-tool-subject={item.subject}
        title={
          item.kind === "tool" ? (
            <code className="font-mono text-[0.8125rem]">{item.name}</code>
          ) : (
            item.name
          )
        }
        description={
          <>
            {item.description.length > 0 ? (
              <span className="block">{item.description}</span>
            ) : null}
            <span className="block" data-docode-tool-rule>
              {scope === "workspace"
                ? workspaceSummary(item)
                : personalSummary(item)}
              {choices.limited !== null ? ` ${choices.limited}` : ""}
            </span>
            {item.shares.length > 0 ? (
              <span className="block">
                Shares its rule with {item.shares.join(", ")}.
              </span>
            ) : null}
            {follows !== null ? <span className="block">{follows}</span> : null}
          </>
        }
        control={
          <div className="flex items-center gap-1.5">
            {scope === "personal" && item.locked ? (
              <LockIcon
                className="size-3.5 text-muted-foreground"
                aria-label="Locked"
              />
            ) : null}
            <DisabledReason reason={choices.closed}>
              <Selector
                presentation="adaptive"
                size="sm"
                label={`Rule for ${item.name}`}
                isLabelHidden
                value={choices.value}
                isDisabled={choices.closed !== null || saving !== null}
                options={choices.choices.map((choice) => ({
                  value: choice.rule,
                  label: choice.label,
                  disabled: choice.disabled,
                }))}
                renderValue={(option) =>
                  isRule(option.value) ? shown(option.value) : option.value
                }
                onChange={(next) => {
                  if (!isRule(next) || next === choices.value) return;
                  void save(item.subject, {
                    rules: {
                      [item.subject]:
                        scope === "personal"
                          ? personalRuleToSave(next, item)
                          : next,
                    },
                  });
                }}
              />
            </DisabledReason>
            {scope === "workspace" ? (
              <DisabledReason reason={ownerOnlyReason}>
                <ToggleButton
                  size="sm"
                  label={`Lock ${item.name}`}
                  isIconOnly
                  icon={
                    item.subjectLocked ? (
                      <LockIcon className="size-4" />
                    ) : (
                      <LockOpenIcon className="size-4" />
                    )
                  }
                  isPressed={item.subjectLocked}
                  isDisabled={!isOwner || saving !== null}
                  tooltip={
                    item.subjectLocked
                      ? "Locked: people's own rules are not used. Press to unlock."
                      : "Lock: use this rule alone, whatever people set for themselves."
                  }
                  onPressedChange={(pressed) =>
                    void save(item.subject, {
                      rules: {},
                      locked: { [item.subject]: pressed },
                    })
                  }
                />
              </DisabledReason>
            ) : null}
          </div>
        }
      />
    );
  };

  return (
    <>
      <SettingsNote>
        {scope === "workspace"
          ? "What the agent may do in the workspace's threads. "
          : "What the agent may do in the threads you own. "}
        Off: the agent is not offered the tool. Allow: it uses it without
        asking. Ask first: it asks in the thread and waits for an answer. Never:
        it is refused.{" "}
        {scope === "workspace"
          ? "People can make a tool stricter for themselves under You, Tools, and cannot loosen what is set here; a locked row is used as it is."
          : "The workspace is the ceiling: you can make a tool stricter than the workspace does, not looser."}
      </SettingsNote>
      {value?.list.threadId === null ? (
        <SettingsNote>
          You have no thread yet, so only the built-in tools are listed.
          Plugins' and connectors' tools are listed once you have one.
        </SettingsNote>
      ) : null}
      <SettingsError>{error}</SettingsError>
      {value === undefined ? (
        <SettingsSection title="Tools">
          {answer.error === null ? (
            <SettingsEmptyRow>Loading</SettingsEmptyRow>
          ) : (
            <SettingsError>{answer.error.message}</SettingsError>
          )}
        </SettingsSection>
      ) : sections.length === 0 ? (
        <SettingsSection title="Tools">
          <SettingsEmptyRow>
            This deployment has nothing a rule can be set for.
          </SettingsEmptyRow>
        </SettingsSection>
      ) : (
        sections.map((section) => (
          <SettingsSection
            key={section.key}
            title={section.title}
            data-docode-tools-source={section.key}
            headerAction={
              section.origin === null ? undefined : (
                <span className="flex min-h-7 items-center text-xs text-muted-foreground">
                  {section.origin}
                </span>
              )
            }
          >
            {section.rows.map(row)}
          </SettingsSection>
        ))
      )}
    </>
  );
}
