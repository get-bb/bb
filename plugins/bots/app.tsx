import { useId, useState } from "react";
import {
  Providers,
  Shell,
  Threads,
  ThreadsView,
  Ui,
  type Client,
} from "@get-bb/plugin";
import { definePlugin, useObserve } from "@get-bb/plugin/app";
import { THREAD_INFO_SECTION_GROUPS } from "@get-bb/plugin/ui";
import {
  Bots,
  defaultCapabilities,
  generatedLook,
  followUpLimit,
  learnedLimit,
  type BotCapabilities,
  type Changes,
  type Profile,
} from "./src/contract.js";
import { AppearanceEditor, Sprite } from "./src/appearance.js";
import { ChatMessage } from "./src/chat.js";
import "./src/profile.css";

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

function localTime(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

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
  const [enabled, setEnabled] = useState(!!value.schedule);
  const [learned, setLearned] = useState(value.learned);
  const [goal, setGoal] = useState(value.goal);
  const [plan, setPlan] = useState<boolean>();
  const goalChanged = goal.trim() !== value.goal;
  const planned = !!goal.trim() && (plan ?? (!goalChanged && !!value.followUp));
  const originalTime = value.followUp ? localTime(value.followUp.at) : "";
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
        for (const key of ["autoMemory", "quiet"] as const) {
          if (form.has(key) !== value[key]) changes[key] = form.has(key);
        }
        if (learned !== value.learned) changes.learned = learned.trim();
        if (goalChanged) changes.goal = goal.trim();
        if (planned) {
          const when = text("followUpTime");
          const prompt = text("followUpPrompt");
          const at =
            value.followUp && when === originalTime
              ? value.followUp.at
              : new Date(when).getTime();
          if (
            goalChanged ||
            at !== value.followUp?.at ||
            prompt !== value.followUp.prompt
          )
            changes.followUp = { at, prompt };
        } else if (value.followUp) changes.followUp = null;
        for (const { key } of tools) {
          const checked = access[key];
          if (checked !== value.capabilities[key]) {
            changes.capabilities ??= {};
            changes.capabilities[key] = checked;
          }
        }
        const schedule = enabled
          ? { minutes: Number(text("minutes")), prompt: text("prompt") }
          : null;
        if (JSON.stringify(schedule) !== JSON.stringify(value.schedule)) {
          changes.schedule = schedule;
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
        Save short quotes from your messages as preferences without asking. You
        can edit or clear them below.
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
      <fieldset className="bots-timing">
        <legend>Scheduled work</legend>
        <p>
          Each check uses your model account.{" "}
          {value.paused && "Paused until you resume."}
        </p>
        <label>
          Ongoing goal
          <textarea
            name="goal"
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            maxLength={2000}
            placeholder="Watch for frost until harvest"
          />
        </label>
        <p>
          A goal lets the bot plan up to {followUpLimit} follow-ups, one at a
          time. Changing or clearing the goal cancels its pending follow-up.
        </p>
        {goal.trim() && (
          <>
            <label>
              <input
                type="checkbox"
                checked={planned}
                onChange={(e) => setPlan(e.target.checked)}
              />{" "}
              One-time follow-up
            </label>
            {planned && (
              <>
                <label>
                  Follow up at (local time)
                  <input
                    type="datetime-local"
                    name="followUpTime"
                    required
                    defaultValue={originalTime}
                  />
                </label>
                <p>Choose a time 5 minutes to 30 days from now.</p>
                <label>
                  Follow-up prompt
                  <textarea
                    name="followUpPrompt"
                    maxLength={2000}
                    required
                    defaultValue={value.followUp?.prompt}
                  />
                </label>
              </>
            )}
          </>
        )}
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />{" "}
          Recurring check-in
        </label>
        {enabled && (
          <>
            <label>
              Every (minutes)
              <input
                name="minutes"
                type="number"
                required
                min={1}
                max={525600}
                defaultValue={value.schedule?.minutes ?? 60}
              />
            </label>
            <label>
              What to check
              <textarea
                name="prompt"
                required
                maxLength={2000}
                defaultValue={value.schedule?.prompt}
                placeholder="Check for new releases…"
              />
            </label>
            <p>Changing the check starts a new interval.</p>
          </>
        )}
        <label>
          <input name="quiet" type="checkbox" defaultChecked={value.quiet} />{" "}
          Quiet check-ins
        </label>
        <p>Turn off to see every scheduled check-in and follow-up.</p>
      </fieldset>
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
          scheduled checks. Machine limits still apply. These switches select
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

export function ScheduledWork({
  value,
  onSave,
}: {
  value: Profile;
  onSave: (changes: Changes) => Promise<void>;
}) {
  return (
    <>
      {value.goal && (
        <p>
          <strong>Ongoing goal</strong>
          <br />
          {value.goal}
          <br />
          <small>Automatic follow-ups left: {value.followUpBudget}</small>
        </p>
      )}
      {value.goal && !value.followUp && <p>No follow-up planned</p>}
      {value.followUp && (
        <>
          <p>
            <strong>
              Follow-up · {new Date(value.followUp.at).toLocaleString()}
            </strong>
            <br />
            {value.followUp.prompt}
          </p>
          <button onClick={() => void onSave({ followUp: null })}>
            Cancel follow-up
          </button>
        </>
      )}
      {value.schedule && (
        <p>
          <strong>Every {value.schedule.minutes} min</strong>
          <br />
          {value.schedule.prompt}
          {value.nextAt !== null && (
            <>
              <br />
              Next · {new Date(value.nextAt).toLocaleString()}
            </>
          )}
        </p>
      )}
      {value.lastAt !== null && (
        <p>
          {value.lastResult} · {new Date(value.lastAt).toLocaleString()}
        </p>
      )}
      {value.goal || value.schedule || value.paused ? (
        <>
          <p>
            {value.paused
              ? value.followUp
                ? "Paused · overdue follow-ups run on resume"
                : "Paused"
              : value.quiet
                ? "Quiet check-ins"
                : "All check-ins visible"}
          </p>
          <button onClick={() => void onSave({ paused: !value.paused })}>
            {value.paused ? "Resume" : "Pause"} scheduled work
          </button>{" "}
        </>
      ) : (
        <p>No scheduled check-ins</p>
      )}
    </>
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
  return (
    <Ui.InfoSection label="Bot">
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
                <p>
                  <strong>Instructions</strong>
                  <br />
                  {value.persona}
                </p>
              )}
              {value.memory && (
                <p>
                  <strong>Memory</strong>
                  <br />
                  {value.memory}
                </p>
              )}
              {value.learned ? (
                <details className="bots-learned">
                  <summary>
                    Learned notes{!value.autoMemory && " · learning off"}
                  </summary>
                  <p>{value.learned}</p>
                </details>
              ) : (
                !value.autoMemory && <p>Automatic learning off</p>
              )}
              <p>
                <strong>Tool access</strong>
                <br />
                {tools.every(({ key }) => value.capabilities[key])
                  ? "All tools enabled"
                  : tools
                      .filter(({ key }) => value.capabilities[key])
                      .map(({ name }) => name)
                      .join(", ") || "None"}
              </p>
              <ScheduledWork value={value} onSave={save} />
              <button onClick={() => setEditing(value)}>Edit bot</button>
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
  inject: [Bots, Providers, Threads, Shell, ThreadsView, Ui],
  apply(ctx) {
    function useBotProvider() {
      const { data } = useObserve(ctx.providers.observe());
      return data?.some((provider) => provider.id === "bb--bots") === true;
    }
    function useLook(threadId: string) {
      const { data } = useObserve(ctx.bbBots.appearances());
      return data?.[threadId] ?? generatedLook(threadId);
    }
    function Portrait({ threadId }: { threadId: string }) {
      return (
        <Sprite
          look={useLook(threadId)}
          small
          phase={(threadId.charCodeAt(threadId.length - 1) % 35) / 10}
        />
      );
    }
    function Header({ threadId }: { threadId: string }) {
      const [open, setOpen] = useState(false);
      const look = useLook(threadId);
      const { data } = useObserve(ctx.threads.observe(threadId));
      return (
        <>
          <button
            type="button"
            className="bots-avatar"
            aria-label="Edit bot appearance"
            title="Edit bot appearance"
            onClick={() => setOpen(true)}
          >
            <span>
              <Sprite look={look} small />
            </span>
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
    ctx.shell.agentPresentation.add({
      providerId: "bb--bots",
      activity: "compact",
      message: ChatMessage,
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
