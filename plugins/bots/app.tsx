import { useId, useState } from "react";
import {
  Providers,
  Shell,
  Threads,
  ThreadsView,
  Ui,
  Workspace,
  type Client,
} from "@get-bb/plugin";
import { definePlugin, useObserve } from "@get-bb/plugin/app";
import { THREAD_INFO_SECTION_GROUPS } from "@get-bb/plugin/ui";
import { AgentChat } from "bb-plugin-bb--agent-chat/contract";
import {
  Bots,
  defaultCapabilities,
  generatedLook,
  learnedLimit,
  type BotCapabilities,
  type Changes,
  type Profile,
} from "./src/contract.js";
import { AppearanceEditor, Sprite } from "./src/appearance.js";
import { Activity } from "./src/activity.js";
import { ChatMessage, Thinking } from "./src/chat.js";
import "./src/profile.css";

function Shimmer() {
  return <span className="bots-shimmer" aria-hidden="true" />;
}

function Glyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">
      <path d="M10.8 7V4H7V1h4v2h2V1h5v3h-4.8v3z" />
      <path
        fillRule="evenodd"
        d="M7 6h10a5.5 5.5 0 0 1 5.5 5.5v5A5.5 5.5 0 0 1 17 22H7a5.5 5.5 0 0 1-5.5-5.5v-5A5.5 5.5 0 0 1 7 6ZM7.5 9h9a3.5 3.5 0 0 1 3.5 3.5V15a3.5 3.5 0 0 1-3.5 3.5h-9A3.5 3.5 0 0 1 4 15v-2.5A3.5 3.5 0 0 1 7.5 9Z"
      />
      <path d="M7 11.5h2.7V16H7zm7.3 0H17V16h-2.7z" />
    </svg>
  );
}

const tools: {
  key: keyof BotCapabilities;
  name: string;
  detail: string;
}[] = [
  { key: "webSearch", name: "Web search", detail: "Search the public web." },
  {
    key: "bbSdk",
    name: "bb SDK",
    detail:
      "Use the bb harness SDK, including changes and deletes, from scripts.",
  },
  {
    key: "machines",
    name: "Machines",
    detail: "List your accessible machines and their status.",
  },
  {
    key: "filesystem",
    name: "Files",
    detail:
      "Read and write files and save attachments on any accessible machine.",
  },
  {
    key: "shell",
    name: "Shell",
    detail: "Run commands on machines that allow full access.",
  },
  { key: "skills", name: "Skills", detail: "List and read available skills." },
  {
    key: "browser",
    name: "Browser Automation",
    detail:
      "Run trusted scripts with machine access in a headless browser session.",
  },
  {
    key: "pluginTools",
    name: "Plugin tools",
    detail: "Use all agent-facing tools from installed plugins.",
  },
  {
    key: "subagents",
    name: "Subagents",
    detail:
      "Delegate work to bb harness. Its own permissions can exceed this bot’s.",
  },
];

export function Preferences({
  value,
  onSave,
  onCancel,
}: {
  value: Profile;
  onSave: (patch: Changes) => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const [access, setAccess] = useState(value.capabilities);
  const [learned, setLearned] = useState(value.learned);
  return (
    <form
      className="bots-fields"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const text = (name: string) => String(form.get(name) ?? "").trim();
        const changes: Changes = {};
        for (const key of ["persona", "memory"] as const) {
          if (text(key) !== value[key].trim()) changes[key] = text(key);
        }
        if (form.has("autoMemory") !== value.autoMemory)
          changes.autoMemory = form.has("autoMemory");
        if (learned !== value.learned) {
          changes.expectedLearned = value.learned;
          changes.learned = learned.trim();
        }
        for (const { key } of tools) {
          const checked = access[key];
          if (checked !== value.capabilities[key]) {
            changes.capabilities ??= {};
            changes.capabilities[key] = checked;
          }
        }
        void onSave(changes);
      }}
    >
      <label>
        Instructions
        <textarea
          name="persona"
          maxLength={2000}
          defaultValue={value.persona}
          placeholder="How should I help?"
        />
      </label>
      <label>
        Memory
        <textarea
          name="memory"
          maxLength={8000}
          defaultValue={value.memory}
          placeholder="Notes to remember across turns"
        />
      </label>
      <label>
        <input
          name="autoMemory"
          type="checkbox"
          defaultChecked={value.autoMemory}
        />{" "}
        Learn from conversations
      </label>
      <p>
        {value.legacyLearned
          ? "Pre-upgrade notes kept separately. Reconcile with USER.md before clearing."
          : "Save preferences in USER.md and index decisions in MEMORY.md. Both load with Files and Shell enabled. Clearing learned notes only clears USER.md."}
      </p>
      <label>
        Learned notes
        <textarea
          name="learned"
          maxLength={learnedLimit}
          value={learned}
          onChange={(e) => setLearned(e.target.value)}
          placeholder="Notes the bot saves automatically"
        />
      </label>
      {learned && (
        <button type="button" onClick={() => setLearned("")}>
          Clear learned notes
        </button>
      )}
      <fieldset className="bots-tools">
        <legend>Tool access</legend>
        {tools.some(({ key }) => !value.capabilities[key]) && (
          <button
            type="button"
            disabled={tools.every(({ key }) => access[key])}
            onClick={() => setAccess(defaultCapabilities)}
          >
            Enable all
          </button>
        )}
        <p>
          Like bb harness, enabled tools can run without asking, including on
          scheduled runs. Machine limits still apply. These switches select
          tools, not a sandbox. For example, Shell can still read files when
          Files is off.
        </p>
        {tools.map(({ key, name, detail }) => (
          <label key={key}>
            <input
              type="checkbox"
              name={key}
              aria-label={name}
              aria-describedby={id + key}
              checked={access[key]}
              onChange={(e) =>
                setAccess({ ...access, [key]: e.target.checked })
              }
            />
            <span>
              {name}
              <small id={id + key}>{detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <div>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>{" "}
        <button type="submit">Save</button>
      </div>
    </form>
  );
}

function ProfileSection({
  bots,
  threadId,
  archived,
}: {
  bots: Client<typeof Bots>;
  threadId: string;
  archived: boolean;
}) {
  const snapshot = useObserve(bots.profile(threadId));
  const mayEdit = useObserve(bots.mayEdit(threadId)).data === true;
  const [editing, setEditing] = useState<Profile | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save(changes: Changes) {
    setSaving(true);
    setError("");
    try {
      await bots.update(threadId, changes);
      setEditing(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }
  const value = snapshot.data;
  const enabled = value
    ? tools.filter(({ key }) => value.capabilities[key])
    : [];
  const allEnabled = enabled.length === tools.length;
  return (
    <Ui.InfoSection
      label="Bot"
      accessory={
        value && !editing && allEnabled ? (
          <span className="bots-access">· All tools enabled</span>
        ) : null
      }
      trailing={
        value && mayEdit && !editing && !archived ? (
          <button
            type="button"
            className="bots-info-link"
            disabled={saving}
            onClick={() => setEditing(value)}
          >
            Edit bot
          </button>
        ) : null
      }
    >
      <fieldset className="bots-profile" disabled={saving || archived}>
        {value ? (
          editing ? (
            <Preferences
              value={editing}
              onSave={save}
              onCancel={() => {
                setEditing(null);
                setError("");
              }}
            />
          ) : (
            <>
              {value.persona && (
                <details className="bots-learned">
                  <summary>Instructions</summary>
                  <p>{value.persona}</p>
                </details>
              )}
              {value.memory && (
                <details className="bots-learned">
                  <summary>Memory</summary>
                  <p>{value.memory}</p>
                </details>
              )}
              {value.learned ? (
                <details className="bots-learned">
                  <summary>
                    {value.legacyLearned
                      ? "Pre-upgrade notes"
                      : "Learned notes"}
                    {!value.autoMemory && " · learning off"}
                  </summary>
                  <p>{value.learned}</p>
                </details>
              ) : (
                !value.autoMemory && <p>Automatic learning off</p>
              )}
              {!allEnabled && (
                <details className="bots-learned">
                  <summary>
                    Tool access · {enabled.length} of {tools.length} enabled
                  </summary>
                  <p>{enabled.map(({ name }) => name).join(", ") || "None"}</p>
                </details>
              )}
            </>
          )
        ) : snapshot.status === "error" ? (
          "Bot settings unavailable"
        ) : (
          "Loading…"
        )}
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </Ui.InfoSection>
  );
}

export default definePlugin({
  inject: [
    AgentChat,
    Bots,
    Providers,
    Threads,
    Shell,
    ThreadsView,
    Ui,
    Workspace,
  ],
  apply(ctx) {
    function useBotProvider() {
      const { data } = useObserve(ctx.providers.observe());
      return data?.some((provider) => provider.id === "bb--bots") === true;
    }
    function useLook(threadId: string) {
      const { data, status } = useObserve(ctx.bbBots.appearances());
      if (!data && status !== "error") return null;
      return data?.[threadId] ?? generatedLook(threadId);
    }
    function Portrait({ threadId }: { threadId: string }) {
      const look = useLook(threadId);
      if (!look) return <Shimmer />;
      return (
        <Sprite
          look={look}
          small
          phase={(threadId.charCodeAt(threadId.length - 1) % 35) / 10}
        />
      );
    }
    function Header({ threadId }: { threadId: string }) {
      const [open, setOpen] = useState(false);
      const look = useLook(threadId);
      const { data } = useObserve(ctx.threads.observe(threadId));
      const mayEdit = useObserve(ctx.bbBots.mayEdit(threadId)).data === true;
      if (!look)
        return (
          <span className="bots-avatar">
            <Shimmer />
          </span>
        );
      if (!mayEdit)
        return (
          <span className="bots-avatar">
            <Sprite look={look} small />
          </span>
        );
      return (
        <>
          <button
            type="button"
            className="bots-avatar"
            aria-label="Edit bot appearance"
            title="Edit bot appearance"
            onClick={() => setOpen(true)}
            onPointerMove={(event) => {
              if (!look[3] || event.pointerType === "touch") return;
              const face = event.currentTarget;
              const { left, top, width, height } = face.getBoundingClientRect();
              face.style.setProperty(
                "--bots-x",
                ((event.clientX - left) / width - 0.5) * 12 + "px",
              );
              face.style.setProperty(
                "--bots-y",
                ((event.clientY - top) / height - 0.5) * 10 + "px",
              );
            }}
          >
            <Sprite look={look} small />
          </button>
          {open && (
            <AppearanceEditor
              threadId={threadId}
              title={data?.title || data?.titleFallback || "Bot"}
              look={look}
              onSave={async (next) => {
                await ctx.bbBots.update(threadId, { look: next });
              }}
              onClose={() => setOpen(false)}
            />
          )}
        </>
      );
    }
    function Waiting({
      threadId,
      action,
    }: {
      threadId: string;
      action: string | null;
    }) {
      const { data } = useObserve(ctx.bbBots.activity(threadId));
      return (
        <Thinking
          tasks={data}
          portrait={<Portrait threadId={threadId} />}
          action={action}
        />
      );
    }
    ctx.shell.agentPresentation.add({
      providerId: "bb--bots",
      activity: "hidden",
      message: ChatMessage,
      timelineFooter: function Indicator({ threadId, working, action }) {
        return useBotProvider() && working ? (
          <Waiting key={threadId} threadId={threadId} action={action} />
        ) : null;
      },
      icon: function BotIcon({ threadId, className }) {
        const enabled = useBotProvider();
        return (
          <span className={className}>
            {enabled && threadId ? <Portrait threadId={threadId} /> : <Glyph />}
          </span>
        );
      },
      threadHeader: function BotHeader({ threadId }) {
        return useBotProvider() ? <Header threadId={threadId} /> : null;
      },
    });
    function BotActivity({
      threadId,
      card = false,
    }: {
      threadId: string;
      card?: boolean;
    }) {
      const { data } = useObserve(ctx.threads.observe(threadId));
      return useBotProvider() && data?.providerId === "bb--bots" ? (
        <Activity
          key={threadId}
          threadId={threadId}
          bots={ctx.bbBots}
          card={card}
        />
      ) : null;
    }
    ctx.threadsView.contextItem.add({
      id: "activity",
      title: "Activity",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: -10,
      card: {
        section: ({ threadId }) => <BotActivity threadId={threadId} card />,
      },
    });
    ctx.threadsView.infoSection.add({
      id: "activity",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: -10,
      component: BotActivity,
    });
    ctx.threadsView.infoSection.add({
      id: "settings",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: 0,
      component: function BotInfo({ threadId }) {
        const { data } = useObserve(ctx.threads.observe(threadId));
        return useBotProvider() && data?.providerId === "bb--bots" ? (
          <ProfileSection
            key={threadId}
            bots={ctx.bbBots}
            threadId={threadId}
            archived={data.archivedAt !== null}
          />
        ) : null;
      },
    });
  },
});
