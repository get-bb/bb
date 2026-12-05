import { ProvenancePill } from "./ProvenancePill";
import type { CSSProperties, ReactNode } from "react";
import type { SkillProvider } from "@bb/server-contract";
import {
  ResourceInstallControl,
  ResourceListState,
  ResourceOverflowMenu,
} from "@bb/shared-ui/resource-list";
import { ProviderLogo, SkillProvenanceTooltip } from "./SkillsCollection";
import { BbLogo } from "@bb/shared-ui/bb-mark";
import { SkillDetailView } from "./SkillDetailView";
export default { title: "Skills/Detail states" };
const noop = () => {};
function Story({
  title,
  description,
  renderedLabel = "Rendered page",
  renderedNote = "The real component",
  children,
}: {
  title: string;
  description: string;
  renderedLabel?: string;
  renderedNote?: string;
  children: ReactNode;
}) {
  return (
    <main
      className="mx-auto w-full max-w-[72rem] space-y-4 px-5 py-6"
      style={{ "--story-doc-width": "232px" } as CSSProperties}
    >
      <header>
        <h1 className="text-lg font-semibold text-foreground">{title}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          {description}
        </p>
      </header>
      <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
        <div className="grid grid-cols-[var(--story-doc-width)_minmax(0,1fr)] max-[900px]:hidden">
          <span className="flex flex-col border-r border-border bg-surface-recessed px-4 py-2">
            <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              State
            </span>
            <span className="text-2xs text-subtle-foreground">
              When it happens
            </span>
          </span>
          <span className="flex flex-col px-4 py-2">
            <span className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              {renderedLabel}
            </span>
            <span className="text-2xs text-subtle-foreground">
              {renderedNote}
            </span>
          </span>
        </div>
        {children}
      </div>
    </main>
  );
}

function State({
  name,
  note,
  children,
}: {
  name: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <section className="grid grid-cols-[var(--story-doc-width)_minmax(0,1fr)] items-start max-[900px]:grid-cols-1">
      <div className="h-full border-r border-border bg-surface-recessed max-[900px]:border-b max-[900px]:border-r-0">
        <div className="sticky top-0 px-4 py-4">
          <h2 className="text-sm font-medium text-foreground">{name}</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {note}
          </p>
        </div>
      </div>
      <div className="min-w-0 px-5 py-5">{children}</div>
    </section>
  );
}

const SKILL_PATH = "/Users/you/.bb/skills/writing-voice/SKILL.md";

function SkillLeading({ provider }: { provider: SkillProvider | null }) {
  if (provider === null) {
    return <BbLogo />;
  }
  return <ProviderLogo providerId={provider} className="size-4" />;
}

function Skill({
  files = [SKILL_PATH],
  contentState = {
    kind: "ready" as const,
    content:
      "# writing-voice\n\nLead with the answer. Cut hedging. Prefer short sentences.",
  },
  titleBadge,
  headerActions,
  provider = null,
}: {
  files?: readonly string[];
  contentState?: Parameters<typeof SkillDetailView>[0]["contentState"];
  titleBadge?: Parameters<typeof SkillDetailView>[0]["titleBadge"];
  headerActions?: Parameters<typeof SkillDetailView>[0]["headerActions"];
  provider?: SkillProvider | null;
}) {
  return (
    <SkillDetailView
      leading={<SkillLeading provider={provider} />}
      title="writing-voice"
      path={SKILL_PATH}
      files={files}
      selectedPath={files[0] ?? SKILL_PATH}
      onSelectFile={noop}
      contentState={contentState}
      titleBadge={titleBadge}
      headerActions={headerActions}
    />
  );
}

export function SkillDetailStates() {
  return (
    <Story
      title="Skill detail states"
      description="A skill page is Files (only when there is more than one) then Definition. Everything else is a state of those two sections or of the route around them."
    >
      <State
        name="Single file"
        note="The common case: one SKILL.md, so no Files section is rendered."
      >
        <Skill />
      </State>

      <State
        name="Multiple files"
        note="Files appears above Definition and never below it."
      >
        <Skill
          files={[SKILL_PATH, "/Users/you/.bb/skills/writing-voice/tone.md"]}
        />
      </State>

      <State
        name="Provider-owned"
        note="A skill discovered under Claude Code or Codex carries that provider's logo where a bb-owned skill carries the bb mark."
      >
        <Skill provider="claude-code" />
      </State>

      <State
        name="Content loading"
        note="The selected file is still being read. The page keeps its shape."
      >
        <Skill contentState={{ kind: "loading" }} />
      </State>

      <State
        name="Content failed"
        note="Explains what failed and offers a specific retry inside the affected section. The copy stays neutral; the red icon carries failure severity."
      >
        <Skill
          contentState={{
            kind: "error",
            message: "Couldn't read SKILL.md.",
            onRetry: noop,
          }}
        />
      </State>

      <State
        name="BB Official"
        note="A skill that ships with bb uses the same publisher badge as a BB Official plugin. Its read-only behavior remains a separate permission fact."
      >
        <Skill
          titleBadge={{
            label: "BB Official",
            tooltip: "Ships with bb",
          }}
        />
      </State>

      <State
        name="Included"
        note="A skill supplied by another plugin names that dependency without implying that the skill was acquired separately."
      >
        <Skill
          titleBadge={{
            label: "Included",
            tooltip: (
              <SkillProvenanceTooltip
                prefix="Included with"
                providerId={null}
                name="GitHub plugin"
              />
            ),
          }}
        />
      </State>

      <State
        name="Imported"
        note="Ownership is passive: a skill bb cannot write shows its origin as a status, with no edit or acquisition control."
      >
        <Skill
          provider="claude-code"
          titleBadge={{
            label: "Imported",
            tooltip: (
              <SkillProvenanceTooltip
                prefix="Discovered from"
                providerId="claude-code"
                name="Claude Code"
              />
            ),
          }}
        />
      </State>

      <State
        name="Before ownership"
        note="A registry skill has no ownership badge. Fork is the acquisition action at the trailing edge of the detail header."
      >
        <Skill
          headerActions={
            <ResourceInstallControl
              accessibleLabel="Fork writing-voice into a new bb skill"
              label="Fork"
              icon="Fork"
              onAction={noop}
            />
          }
        />
      </State>

      <State
        name="Route loading"
        note="Before the skill itself resolves. Shares one treatment with plugins and automations."
      >
        <ResourceListState
          state="loading"
          message="Loading skill"
          layout="detail"
        />
      </State>

      <State name="Route not found" note="The skill does not exist locally.">
        <ResourceListState
          state="empty"
          message="Skill not found."
          layout="detail"
        />
      </State>

      <State
        name="Source unavailable"
        note="Deliberately distinct from not-found: the skill exists, its external source does not."
      >
        <ResourceListState
          state="error"
          message="This registry skill is no longer available from its source."
          layout="detail"
          onRetry={noop}
        />
      </State>
    </Story>
  );
}

function NoControl({ children }: { children: ReactNode }) {
  return (
    <span className="text-xs italic text-subtle-foreground">{children}</span>
  );
}

function ControlTable({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div>
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="max-w-full overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
          <thead className="bg-surface-recessed/55 text-xs text-muted-foreground">
            <tr>
              <th className="w-48 px-3 py-2 text-left font-medium">State</th>
              <th className="w-64 px-3 py-2 text-left font-medium">
                Rendered control
              </th>
              <th className="px-3 py-2 text-left font-medium">Meaning</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">{children}</tbody>
        </table>
      </div>
    </section>
  );
}

function ControlRow({
  state,
  control,
  meaning,
}: {
  state: string;
  control: ReactNode;
  meaning: ReactNode;
}) {
  return (
    <tr>
      <th className="px-3 py-2.5 text-left align-top text-xs font-medium text-foreground">
        {state}
      </th>
      <td className="px-3 py-2.5 text-left align-top">
        <div className="flex min-h-7 items-start justify-start">{control}</div>
      </td>
      <td className="px-3 py-2.5 text-left align-top text-xs leading-relaxed text-muted-foreground">
        {meaning}
      </td>
    </tr>
  );
}

const skillLocalItems = [
  { label: "Edit", icon: "Edit" as const, onSelect: noop },
  { label: "Open source", icon: "ExternalLink" as const, onSelect: noop },
  { kind: "separator" as const },
  {
    label: "Delete",
    icon: "Trash2" as const,
    tone: "destructive" as const,
    onSelect: noop,
  },
];

export function SkillControlStates() {
  return (
    <main className="mx-auto w-full max-w-[72rem] space-y-8 px-5 py-6">
      <ControlTable
        title="Before ownership"
        description="Fork starts a new bb skill based on a registry source."
      >
        <ControlRow
          state="Skill · Fork"
          control={
            <ResourceInstallControl
              accessibleLabel="Fork example skill into a new bb skill"
              label="Fork"
              icon="Fork"
              onAction={noop}
            />
          }
          meaning="Creates a new bb-owned skill from a registry source on the skill detail page."
        />
        <ControlRow
          state="Skill · forking"
          control={
            <ResourceInstallControl
              accessibleLabel="Fork example skill into a new bb skill"
              label="Fork"
              icon="Fork"
              pending
              pendingLabel="Forking"
              onAction={noop}
            />
          }
          meaning="The sibling skill acquisition action while the fork is in flight."
        />
      </ControlTable>

      <ControlTable
        title="Owned detail-page badges"
        description="Badges appear only when provenance changes how the resource should be understood. Ordinary owned resources stay unlabelled in their detail-page stories."
      >
        <ControlRow
          state="Skill · BB Official"
          control={
            <ProvenancePill label="BB Official" tooltip="Ships with bb" />
          }
          meaning="A skill that ships with bb."
        />
        <ControlRow
          state="Skill · Included"
          control={
            <ProvenancePill
              label="Included"
              tooltip={
                <SkillProvenanceTooltip
                  prefix="Included with"
                  providerId="claude-code"
                  name="GitHub plugin"
                />
              }
            />
          }
          meaning="A skill bundled inside another plugin."
        />
        <ControlRow
          state="Skill · Imported"
          control={
            <ProvenancePill
              label="Imported"
              tooltip={
                <SkillProvenanceTooltip
                  prefix="Discovered from"
                  providerId="claude-code"
                  name="Claude Code"
                />
              }
            />
          }
          meaning="A skill discovered from another provider."
        />
      </ControlTable>

      <ControlTable
        title="Skill ownership actions"
        description="Only mutable local skills expose ownership actions; provenance badges remain passive."
      >
        <ControlRow
          state="Fork · browse card"
          control={
            <ResourceInstallControl
              accessibleLabel="Fork example skill into a new bb skill"
              label="Fork"
              icon="Fork"
              presentation="icon"
              tooltip="Fork example skill"
              onAction={noop}
            />
          }
          meaning="The same action in the compact card-header presentation."
        />
        <ControlRow
          state="Local actions"
          control={
            <ResourceOverflowMenu
              label="Local skill actions"
              items={skillLocalItems}
            />
          }
          meaning="A bb-owned skill can be edited, opened, or deleted."
        />
        <ControlRow
          state="Read-only actions"
          control={<NoControl>No ownership menu</NoControl>}
          meaning="BB Official, Included, and Imported skills expose provenance without pretending they are mutable."
        />
      </ControlTable>
    </main>
  );
}
