/**
 * Agents (Do Code, renamed): its sidebar of shared threads, a thread with its messages and tool
 * calls, and the composer, drawn as BB draws its own. The thread's text is made up.
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { IconButton } from "@astryxdesign/core/IconButton";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Switch } from "@astryxdesign/core/Switch";
import { Fragment, type ReactNode } from "react";
import { archived, archivedCount, threadGroups } from "./data.ts";
import { Icons } from "./icons.tsx";
import {
  BackForward,
  CardBox,
  Main,
  Section,
  Setting,
  Shelf,
  Sidebar,
  SidebarLabel,
  SidebarRow,
  Workspace,
  WorkspaceFoot,
} from "./shell.tsx";

/**
 * Agents' sidebar: everyone's threads by when they changed, which scroll; Archived pinned under
 * them; then the workspace's row, the way to Agents' own settings.
 */
function AgentsSidebar({
  open,
  archivedOpen = false,
}: {
  readonly open: string | undefined;
  readonly archivedOpen?: boolean;
}) {
  return (
    <Sidebar
      top={
        <>
          <SidebarRow
            icon={<Icons.newThread />}
            label="New thread"
            href="#/agents/new"
          />
          <BackForward />
        </>
      }
      pinned={
        <Shelf
          label="Archived"
          count={archivedCount}
          isOpenAtFirst={archivedOpen}
        >
          {archived.map((thread) => (
            <SidebarRow
              key={thread.title}
              label={thread.title}
              href="#/agents/thread"
              meta={thread.when}
            />
          ))}
          <SidebarRow label="All archived threads" meta={archivedCount} />
        </Shelf>
      }
      foot={<WorkspaceFoot app="Agents" href="#/agents/settings" />}
    >
      {threadGroups.map((group) => (
        <Fragment key={group.label}>
          <SidebarLabel>{group.label}</SidebarLabel>
          {group.threads.map((thread) => (
            <SidebarRow
              key={thread.title}
              label={thread.title}
              href="#/agents/thread"
              current={thread.title === open}
              meta={
                thread.working === true ? (
                  <span className="bbl-working">Working</span>
                ) : undefined
              }
            />
          ))}
        </Fragment>
      ))}
    </Sidebar>
  );
}

/** A picker in the composer's row: a model, where a thread runs, how edits are taken. */
function Picker({
  icon,
  label,
}: {
  readonly icon?: ReactNode;
  readonly label: string;
}) {
  return (
    <button type="button" className="bbl-picker">
      {icon}
      {label}
      <Icons.chevronDown />
    </button>
  );
}

function Composer({
  placeholder,
  home = false,
}: {
  readonly placeholder: string;
  readonly home?: boolean;
}) {
  return (
    <div className="bbl-composer-wrap">
      <div className="bbl-composer" data-home={home ? "" : undefined}>
        <div className="bbl-composer-input">{placeholder}</div>
        <div className="bbl-composer-foot">
          <IconButton
            label="Attach"
            icon={<Icons.attach />}
            variant="ghost"
            size="sm"
          />
          <Picker label="Claude Opus 4.5 High" />
          <span className="bbl-grow" />
          <IconButton
            label="Dictate"
            icon={<Icons.mic />}
            variant="ghost"
            size="sm"
          />
          <button type="button" className="bbl-send" aria-label="Send" disabled>
            <Icons.send />
          </button>
        </div>
      </div>
      <div className="bbl-composer-under">
        <Picker icon={<Icons.laptop />} label="On server" />
        <Picker icon={<Icons.folder />} label="bb-box" />
        <span className="bbl-grow" />
        <Picker label="Accept edits" />
      </div>
    </div>
  );
}

function Tool({
  icon,
  verb,
  target,
  end,
}: {
  readonly icon: ReactNode;
  readonly verb: string;
  readonly target: string;
  readonly end?: ReactNode;
}) {
  return (
    <div className="bbl-tool">
      {icon}
      <span>{verb}</span>
      <span className="bbl-tool-target">{target}</span>
      {end}
    </div>
  );
}

const themeCode = `export const bbTheme = defineTheme({
  name: "bb",
  extends: neutralTheme,
  tokens: { "--color-background-body": bb.canvas },
});`;

/**
 * A thread: two people's messages, the agent's tool calls and reply, the composer.
 * `archivedOpen`: with the Archived shelf open.
 */
export function AgentsThread({
  archivedOpen = false,
}: {
  readonly archivedOpen?: boolean;
}) {
  return (
    <Workspace open="agents">
      <AgentsSidebar
        open="Restyle the shell like BB"
        archivedOpen={archivedOpen}
      />
      <Main
        title="Restyle the shell like BB"
        titleEnd={
          <IconButton
            label="Thread actions"
            icon={<Icons.more />}
            variant="ghost"
            size="sm"
          />
        }
        end={
          <>
            <Button
              label="Shared"
              icon={<Icons.agents size={14} />}
              variant="ghost"
              size="sm"
            />
            <IconButton
              label="Toggle panel"
              icon={<Icons.panel />}
              variant="ghost"
              size="sm"
            />
          </>
        }
      >
        <div className="bbl-scroll">
          <div className="bbl-thread">
            <div className="bbl-turn-user">
              <div className="bbl-bubble">
                Make the shell look like BB: the rail, a flat sidebar, a 48px
                header. Keep Astryx.
              </div>
              <div className="bbl-turn-meta">
                <Avatar name="Ada Lovelace" size={16} tooltip={false} />
                Ada
                <span>10:42 AM</span>
              </div>
            </div>
            <div className="bbl-turn-agent">
              <Tool
                icon={<Icons.terminal />}
                verb="Ran"
                target="rg -n 'bbx-sheet' packages/ui/src"
                end={<span>1s</span>}
              />
              <Tool
                icon={<Icons.file />}
                verb="Read"
                target="packages/ui/src/styles.css"
              />
              <Tool
                icon={<Icons.edit />}
                verb="Edited"
                target="packages/ui/src/bbTheme.ts"
                end={
                  <>
                    <span className="bbl-tool-add">+64</span>
                    <span className="bbl-tool-del">-3</span>
                  </>
                }
              />
              <p>
                The look lives in one place, <code>@bb-box/ui</code>, so the
                shell and every app follow it. Most of BB is tokens: its canvas,
                ink and the grays mixed between them map one for one onto
                Astryx&apos;s roles.
              </p>
              <h2>Plan</h2>
              <ol>
                <li>
                  Define a bb theme over Astryx&apos;s neutral one, with
                  BB&apos;s values.
                </li>
                <li>
                  Drop the floating sheet: the view sits on the canvas, edge to
                  edge.
                </li>
                <li>
                  Give the sidebar, header and rows BB&apos;s sizes in the
                  shared pieces.
                </li>
              </ol>
              <CodeBlock
                code={themeCode}
                language="typescript"
                size="sm"
                width="100%"
              />
            </div>
            <div className="bbl-turn-user">
              <div className="bbl-bubble">
                Yes, and keep the dark mode as BB has it.
              </div>
              <div className="bbl-turn-meta">
                <Avatar name="Grace Hopper" size={16} tooltip={false} />
                Grace
                <span>10:44 AM</span>
              </div>
            </div>
            <div className="bbl-turn-agent">
              <Tool
                icon={<Icons.terminal />}
                verb="Running"
                target="pnpm check"
                end={<Badge variant="neutral" label="server" />}
              />
              <span className="bbl-working">Working...</span>
            </div>
          </div>
        </div>
        <div className="bbl-composer-dock">
          <Composer placeholder="Ask for a follow-up. @ to mention files or threads" />
        </div>
      </Main>
    </Workspace>
  );
}

/** A new thread: the composer at the top of an empty view, as BB's home. */
export function AgentsHome() {
  return (
    <Workspace open="agents">
      <AgentsSidebar open={undefined} />
      <Main
        end={
          <IconButton
            label="Toggle panel"
            icon={<Icons.panel />}
            variant="ghost"
            size="sm"
          />
        }
      >
        <div className="bbl-scroll">
          <div className="bbl-home">
            <Composer placeholder="Ask anything." home />
          </div>
        </div>
      </Main>
    </Workspace>
  );
}

/** A select at the end of a settings row, as BB's: bordered, 200px. */
function Choice({
  label,
  value,
  options,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly string[];
}) {
  return (
    <div className="bbl-choice">
      <Selector
        label={label}
        isLabelHidden
        size="sm"
        value={value}
        options={[...options]}
        onChange={() => {}}
      />
    </div>
  );
}

function On({
  label,
  value = true,
}: {
  readonly label: string;
  readonly value?: boolean;
}) {
  return (
    <Switch label={label} isLabelHidden value={value} onChange={() => {}} />
  );
}

const signIns = [
  {
    name: "Claude Code",
    mark: "C",
    line: "Signed in as ada@example.com, with Claude Max",
    signedIn: true,
    isDefault: true,
  },
  {
    name: "Codex",
    mark: "O",
    line: "Signed in with an API key Ada added",
    signedIn: true,
    isDefault: false,
  },
  {
    name: "Pi",
    mark: "π",
    line: "Not signed in. Threads cannot use it yet.",
    signedIn: false,
    isDefault: false,
  },
];

/**
 * Agents' own settings, opened from the workspace's row at the foot of its sidebar: the agents
 * and their sign-ins, what a new thread starts with, how threads behave, the editor. Its sidebar
 * goes back to the threads, as BB's Settings goes back to the app.
 */
export function AgentsSettings() {
  return (
    <Workspace open="agents">
      <Sidebar
        top={
          <SidebarRow
            icon={<Icons.backTo />}
            label="Back to threads"
            href="#/agents/thread"
          />
        }
        foot={<WorkspaceFoot app="Agents" href="#/agents/settings" current />}
      >
        <SidebarRow
          icon={<Icons.key />}
          label="Models and sign-ins"
          href="#/agents/settings"
          current
        />
        <SidebarRow icon={<Icons.settings />} label="Defaults" />
        <SidebarRow icon={<Icons.agents />} label="Threads" />
        <SidebarRow icon={<Icons.file />} label="Editor" />
      </Sidebar>
      <Main title="Agents settings" strong>
        <div className="bbl-scroll">
          <div className="bbl-column">
            <Section
              title="Agents and sign-ins"
              description="The agents threads can run, and the accounts they run under. Ada and Grace can change these."
              end={
                <Button label="Add an agent" icon={<Icons.add />} size="sm" />
              }
            >
              <CardBox>
                {signIns.map((agent) => (
                  <Setting
                    key={agent.name}
                    start={<span className="bbl-agent-mark">{agent.mark}</span>}
                    title={
                      <>
                        <span>{agent.name}</span>
                        {agent.isDefault && (
                          <Badge variant="neutral" label="Default" />
                        )}
                      </>
                    }
                    strong
                    description={agent.line}
                    end={
                      agent.signedIn ? (
                        <MoreMenu
                          size="sm"
                          label={`More actions for ${agent.name}`}
                          items={[
                            { label: "Make it the default", onClick: () => {} },
                            { label: "Sign out", onClick: () => {} },
                          ]}
                        />
                      ) : (
                        <Button label="Sign in" size="sm" />
                      )
                    }
                  />
                ))}
              </CardBox>
            </Section>
            <Section
              title="Defaults"
              description="What a new thread starts with. Each thread can change them from its composer."
            >
              <CardBox>
                <Setting
                  title="Model"
                  description="Among the models of the agents signed in."
                  end={
                    <Choice
                      label="Model"
                      value="Claude Opus 4.5"
                      options={[
                        "Claude Opus 4.5",
                        "Claude Sonnet 4.5",
                        "GPT-5.2",
                        "GPT-5.2 Codex",
                      ]}
                    />
                  }
                />
                <Setting
                  title="Reasoning"
                  description="More thinks longer before it answers, and costs more."
                  end={
                    <SegmentedControl
                      label="Reasoning"
                      size="sm"
                      value="high"
                      onChange={() => {}}
                    >
                      <SegmentedControlItem value="low" label="Low" />
                      <SegmentedControlItem value="medium" label="Medium" />
                      <SegmentedControlItem value="high" label="High" />
                    </SegmentedControl>
                  }
                />
                <Setting
                  title="Edits"
                  description="Whether the agent asks before it changes files and runs commands."
                  end={
                    <Choice
                      label="Edits"
                      value="Accept edits"
                      options={["Ask first", "Accept edits", "Full access"]}
                    />
                  }
                />
                <Setting
                  title="Where threads run"
                  description="A computer from Machines, and the folder to start in."
                  end={
                    <Choice
                      label="Where threads run"
                      value="On server"
                      options={["On server", "ada-macbook"]}
                    />
                  }
                />
              </CardBox>
            </Section>
            <Section title="Threads">
              <CardBox>
                <Setting
                  title="Collapse finished turns"
                  description="Fold a finished turn's work into one row and keep its answer in view."
                  end={<On label="Collapse finished turns" />}
                />
                <Setting
                  title="Release idle agents"
                  description="Stop an agent that has been quiet this long, to free the server's memory. Its thread picks up on the next message."
                  end={
                    <Choice
                      label="Release idle agents"
                      value="30 minutes"
                      options={["10 minutes", "30 minutes", "2 hours", "Never"]}
                    />
                  }
                />
                <Setting
                  title="Archive quiet threads"
                  description="Move a thread to Archived when nobody has written in it for a while."
                  end={
                    <Choice
                      label="Archive quiet threads"
                      value="After 30 days"
                      options={["After 7 days", "After 30 days", "Never"]}
                    />
                  }
                />
              </CardBox>
            </Section>
            <Section title="Editor">
              <CardBox>
                <Setting
                  title="Show changes"
                  end={
                    <SegmentedControl
                      label="Show changes"
                      size="sm"
                      value="unified"
                      onChange={() => {}}
                    >
                      <SegmentedControlItem value="unified" label="Unified" />
                      <SegmentedControlItem
                        value="split"
                        label="Side by side"
                      />
                    </SegmentedControl>
                  }
                />
                <Setting
                  title="Wrap long lines"
                  end={<On label="Wrap long lines" value={false} />}
                />
              </CardBox>
            </Section>
          </div>
        </div>
      </Main>
    </Workspace>
  );
}
