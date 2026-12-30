import { useEffect, useState } from "react";
import { ThreadsView, Ui, Workspace, type Client } from "@get-bb/plugin";
import { useObserve } from "@get-bb/plugin/app";
import type { Bots } from "./contract.js";
import { cadence, finished, type Command, type Task } from "./tasks.js";
import "./activity.css";

function time(at: number, full = false) {
  const date = new Date(at);
  return date.toLocaleString(undefined, {
    ...(full || date.toDateString() !== new Date().toDateString()
      ? { month: "short", day: "numeric" }
      : {}),
    hour: "numeric",
    minute: "2-digit",
  });
}
function local(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function status(t: Task, now: number) {
  if (t.status === "paused") return "Paused";
  if (t.status === "blocked") return "Needs you";
  if (t.status === "completed") return "Done";
  if (t.status === "cancelled") return "Cancelled";
  if (t.run) return "Checking";
  return t.nextAt <= now ? "Due" : time(t.nextAt);
}
function Glyph({ task: t }: { task: Task }) {
  if (t.status === "paused")
    return (
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        fill="currentColor"
        aria-hidden
      >
        <rect x="2.5" y="1.5" width="2.5" height="9" rx="1" />
        <rect x="7" y="1.5" width="2.5" height="9" rx="1" />
      </svg>
    );
  return (
    <Ui.Icon
      aria-hidden
      name={
        t.status === "blocked"
          ? "AlertCircle"
          : t.status === "completed"
            ? "CircleCheck"
            : t.status === "cancelled"
              ? "CircleX"
              : "Clock"
      }
    />
  );
}
type Change = (op: Command) => void;

const intervals = [15, 30, 60, 180, 360, 720, 1440, 10080];
export function TaskEditor({
  item,
  change,
  cancel,
}: {
  item: Task | null;
  change: Change;
  cancel: () => void;
}) {
  const [start] = useState(Date.now);
  const [repeat, setRepeat] = useState(
    item?.everyMinutes
      ? intervals.includes(item.everyMinutes)
        ? String(item.everyMinutes)
        : "custom"
      : "once",
  );
  return (
    <form
      className="bots-profile bots-fields bots-task-editor"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const at = String(fields.get("at"));
        const everyMinutes =
          repeat === "custom" ? Number(fields.get("minutes")) : Number(repeat);
        change({
          ...(item
            ? { action: "edit", id: item.id, revision: item.revision }
            : { action: "create" }),
          title: String(fields.get("title")),
          instructions: String(fields.get("instructions")),
          ...(at ? { at: new Date(at).getTime() } : {}),
          ...(everyMinutes ? { everyMinutes } : {}),
        });
      }}
    >
      <label>
        Name
        <input
          type="text"
          name="title"
          required
          maxLength={120}
          defaultValue={item?.title}
          placeholder="Watch launch coverage"
        />
      </label>
      <label>
        What should I do?
        <textarea
          name="instructions"
          required
          maxLength={2000}
          defaultValue={item?.instructions}
          placeholder="What to check, when to tell you and when to stop"
        />
      </label>
      <label>
        Next check · local time
        <input
          type="datetime-local"
          name="at"
          defaultValue={item && item.nextAt > start ? local(item.nextAt) : ""}
        />
      </label>
      <label>
        Repeat
        <select
          value={repeat}
          onChange={(e) => setRepeat(e.currentTarget.value)}
        >
          <option value="once">Once</option>
          {intervals.map((n) => (
            <option key={n} value={n}>
              {cadence(n)}
            </option>
          ))}
          <option value="custom">Custom interval…</option>
        </select>
      </label>
      {repeat === "custom" && (
        <label>
          Every (minutes)
          <input
            type="number"
            name="minutes"
            required
            min={5}
            max={525600}
            defaultValue={item?.everyMinutes}
          />
        </label>
      )}
      <p>
        Leave the time blank to start when idle. Checks use your model account
        and enabled tools.{" "}
        {item && item.status !== "active" ? "Resume separately to start." : ""}
      </p>
      <button type="submit">{item ? "Save" : "Add task"}</button>{" "}
      <button type="button" onClick={cancel}>
        Cancel
      </button>
    </form>
  );
}

export function TaskDetails({
  item: t,
  change,
  edit,
}: {
  item: Task;
  change: Change;
  edit: () => void;
}) {
  const [ending, setEnding] = useState(false);
  const key = { id: t.id, revision: t.revision };
  const latest = t.history.find((h) => h.result);
  return (
    <div className="bots-task-content">
      <p>{t.instructions}</p>
      {t.run && (
        <p>A submitted check can still finish. Stop it in the thread.</p>
      )}
      {!finished(t) && (
        <div className="bots-task-controls">
          {ending ? (
            <>
              <button
                type="button"
                onClick={() => change({ ...key, action: "cancel" })}
              >
                Confirm cancellation
              </button>
              <button type="button" onClick={() => setEnding(false)}>
                Keep task
              </button>
            </>
          ) : (
            <>
              {t.status === "active" ? (
                <button
                  type="button"
                  onClick={() => change({ ...key, action: "pause" })}
                >
                  Pause
                </button>
              ) : (
                !t.run && (
                  <button
                    type="button"
                    onClick={() => change({ ...key, action: "resume" })}
                  >
                    Resume
                  </button>
                )
              )}
              {!t.run && (
                <>
                  <button type="button" onClick={edit}>
                    Edit
                  </button>
                  {t.status === "active" && (
                    <button
                      type="button"
                      onClick={() => change({ ...key, action: "run" })}
                    >
                      Run now
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => change({ ...key, action: "complete" })}
                  >
                    Mark done
                  </button>
                </>
              )}
              <button type="button" onClick={() => setEnding(true)}>
                Cancel task
              </button>
            </>
          )}
        </div>
      )}
      {latest && (
        <p className="bots-last-check">
          <time dateTime={new Date(latest.at).toISOString()}>
            Last check · {time(latest.at, true)}
          </time>
          {latest.text}
        </p>
      )}
      <details className="bots-task-history">
        <summary>History</summary>
        <ol>
          {t.history.map((h, i) => (
            <li key={h.at + ":" + i}>
              <time dateTime={new Date(h.at).toISOString()}>
                {time(h.at, true)}
              </time>
              {h.text}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}
function TaskLine({
  now,
  item: t,
  edit,
  change,
}: {
  now: number;
  item: Task;
  edit: () => void;
  change: Change;
}) {
  return (
    <details className="bots-task">
      <summary>
        <span className="bots-task-glyph">
          <Glyph task={t} />
        </span>
        <span className="bots-task-title">
          {t.title}
          <svg
            aria-hidden
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
          >
            <path d="m4 2 4 4-4 4" />
          </svg>
        </span>
        <span className="bots-task-status">
          {t.status === "active" && !t.run && t.nextAt > now
            ? "Active"
            : status(t, now)}
        </span>
        <span className="bots-task-sub">
          {cadence(t.everyMinutes)}
          {t.status === "active" && !t.run && t.nextAt > now
            ? " · Next " + time(t.nextAt, true)
            : ""}
        </span>
      </summary>
      <TaskDetails item={t} change={change} edit={edit} />
    </details>
  );
}

export function Activity({
  threadId,
  bots,
  card,
  archived,
}: {
  threadId: string;
  bots: Client<typeof Bots>;
  card: boolean;
  archived: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(interval);
  }, []);
  const panel = Workspace.usePanel();
  const snapshot = useObserve(bots.activity(threadId));
  const [editing, setEditing] = useState<Task | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const change: Change = (op) => void submit(op);
  async function submit(op: Command) {
    setBusy(true);
    setError("");
    try {
      await bots.task(threadId, op);
      setEditing(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const tasks = snapshot.data;
  if (!tasks)
    return snapshot.status === "error" ? (
      <p role="alert">Bot activity unavailable</p>
    ) : null;
  const ongoing = tasks.filter((t) => !finished(t));
  const past = tasks.filter(finished);
  function manage() {
    const info = panel.getTabs().tabs.find((t) => t.detail.kind === "info");
    if (!info || !panel.selectTab(info.key))
      setError("Open Info to manage tasks.");
  }
  const button = card ? (
    <button type="button" className="bots-activity-link" onClick={manage}>
      Manage
    </button>
  ) : archived || editing !== undefined ? null : (
    <button
      type="button"
      className="bots-activity-link"
      onClick={() => setEditing(null)}
    >
      Add task
    </button>
  );
  const line = (t: Task) => (
    <TaskLine
      now={now}
      key={t.id}
      item={t}
      change={change}
      edit={() => setEditing(t)}
    />
  );
  if (card && !ongoing.length) return null;
  return (
    <Ui.InfoSection label="Activity" count={ongoing.length} trailing={button}>
      {card ? (
        <Ui.InfoList
          items={ongoing}
          getKey={(t) => t.id}
          limit={4}
          renderItem={(t) => (
            <ThreadsView.ThreadContextCardRow
              leading={<Glyph task={t} />}
              label={t.title}
              title={t.title + " · " + cadence(t.everyMinutes)}
              trailing={status(t, now)}
              onClick={manage}
            />
          )}
        />
      ) : (
        <fieldset className="bots-activity" disabled={archived || busy}>
          {editing !== undefined ? (
            <TaskEditor
              item={editing}
              change={change}
              cancel={() => {
                setEditing(undefined);
                setError("");
              }}
            />
          ) : (
            <>
              {ongoing.length ? (
                <Ui.InfoList
                  items={ongoing}
                  getKey={(t) => t.id}
                  limit={5}
                  renderItem={line}
                />
              ) : (
                <p>No ongoing tasks</p>
              )}
              {past.length > 0 && (
                <details className="bots-task-past">
                  <summary>Finished · {past.length}</summary>
                  <Ui.InfoList
                    items={past}
                    getKey={(t) => t.id}
                    limit={3}
                    renderItem={line}
                  />
                </details>
              )}
            </>
          )}
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
    </Ui.InfoSection>
  );
}
