import { useState } from "react";
import { Shell, Threads, ThreadsView, type Client } from "@get-bb/plugin";
import { definePlugin, useObserve } from "@get-bb/plugin/app";
import { InfoSection, THREAD_INFO_SECTION_GROUPS } from "@get-bb/plugin/ui";
import {
  Bots,
  generatedLook,
  type Changes,
  type Profile,
} from "./src/contract.js";
import { AppearanceEditor, Sprite } from "./src/appearance.js";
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

function Preferences({
  value,
  onSave,
  onCancel,
}: {
  value: Profile;
  onSave: (patch: Changes) => Promise<void>;
  onCancel: () => void;
}) {
  const [enabled, setEnabled] = useState(!!value.schedule);
  return (
    <form
      className="bots-fields"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const text = (name: string) => String(form.get(name) ?? "").trim();
        const changes: Changes = {};
        if (text("persona") !== value.persona)
          changes.persona = text("persona");
        if (text("memory") !== value.memory) changes.memory = text("memory");
        const schedule = enabled
          ? { minutes: Number(text("minutes")), prompt: text("prompt") }
          : null;
        if (JSON.stringify(schedule) !== JSON.stringify(value.schedule)) {
          changes.schedule = schedule;
          changes.paused = false;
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
          <p>
            Changing the check starts a new interval. Each check posts here and
            uses your model account.
          </p>
        </>
      )}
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
    <InfoSection label="Bot">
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
              {value.schedule ? (
                <>
                  <p>
                    <strong>
                      {value.paused ? "Paused · " : ""}Every{" "}
                      {value.schedule.minutes} min
                    </strong>
                    <br />
                    {value.schedule.prompt}
                  </p>
                  {value.nextAt && (
                    <p>Next · {new Date(value.nextAt).toLocaleString()}</p>
                  )}
                  {value.lastAt && (
                    <p>
                      {value.lastResult} ·{" "}
                      {new Date(value.lastAt).toLocaleString()}
                    </p>
                  )}
                  <button onClick={() => void save({ paused: !value.paused })}>
                    {value.paused ? "Resume" : "Pause"} check-ins
                  </button>{" "}
                </>
              ) : (
                <p>No scheduled check-ins</p>
              )}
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
    </InfoSection>
  );
}

export default definePlugin({
  inject: [Bots, Threads, Shell, ThreadsView],
  apply(ctx) {
    function useLook(threadId: string) {
      const { data } = useObserve(ctx.bots.appearances());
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
                await ctx.bots.update(threadId, { look: next });
              }}
              onClose={() => setOpen(false)}
            />
          )}
        </>
      );
    }
    ctx.shell.providerIcon.add({
      providerId: "bots",
      providerKind: "agent",
      icon: ({ threadId, className }) => (
        <span className={className}>
          {threadId ? <Portrait threadId={threadId} /> : <Glyph />}
        </span>
      ),
      threadHeader: Header,
    });
    ctx.threadsView.infoSection.add({
      id: "settings",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: 0,
      component: function BotInfo({ threadId }) {
        const { data } = useObserve(ctx.threads.observe(threadId));
        return data?.providerId === "bots" ? (
          <ProfileSection
            key={threadId}
            bots={ctx.bots}
            threadId={threadId}
            archived={data.archivedAt !== null}
          />
        ) : null;
      },
    });
  },
});
