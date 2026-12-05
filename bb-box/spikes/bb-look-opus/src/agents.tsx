/**
 * Agents (Do Code, renamed): its sidebar of shared threads, a thread with its messages and tool
 * calls, and the composer, drawn as BB draws its own. The thread's text is made up.
 */
import { Avatar } from "@astryxdesign/core/Avatar";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { IconButton } from "@astryxdesign/core/IconButton";
import type { ReactNode } from "react";
import { Icons } from "./icons.tsx";
import {
  BackForward,
  Main,
  Sidebar,
  SidebarLabel,
  SidebarRow,
  Workspace,
} from "./shell.tsx";

const threads = [
  { title: "Restyle the shell like BB", who: "Ada" },
  { title: "Fix the flaky checkout test", who: "Grace" },
  { title: "Machines: show the last time seen", who: "Ada" },
  { title: "Speed up the search index", who: "Linus" },
  { title: "Invite links that expire", who: "Grace" },
];

function AgentsSidebar({ open }: { readonly open: number | undefined }) {
  return (
    <Sidebar
      top={
        <>
          <SidebarRow icon={<Icons.newThread />} label="New thread" />
          <BackForward />
        </>
      }
    >
      <SidebarLabel>Shared threads</SidebarLabel>
      {threads.map((thread, index) => (
        <SidebarRow
          key={thread.title}
          label={thread.title}
          current={index === open}
          meta={
            index === 1 ? (
              <span className="bbl-working">Working</span>
            ) : undefined
          }
        />
      ))}
      <SidebarLabel>Archived</SidebarLabel>
      <SidebarRow label="Echo model for tests" />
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

/** A thread: two people's messages, the agent's tool calls and reply, the composer. */
export function AgentsThread() {
  return (
    <Workspace open="agents">
      <AgentsSidebar open={0} />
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
