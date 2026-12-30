import { useEffect, useState } from "react";
import { ThreadsView, Ui, Workspace, type Client } from "@get-bb/plugin";
import { useObserve } from "@get-bb/plugin/app";
import type { Bots } from "./contract.js";
import { cadence, finished, type Task } from "./tasks.js";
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
export function TaskDetails({ item: t }: { item: Task }) {
  const latest = t.history.find((h) => h.result);
  return (
    <div className="bots-task-content">
      <p>{t.instructions}</p>
      {t.run && <p>Check started · {time(t.run.startedAt, true)}</p>}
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
function TaskLine({ now, item: t }: { now: number; item: Task }) {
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
      <TaskDetails item={t} />
    </details>
  );
}

export function Activity({
  threadId,
  bots,
  card,
}: {
  threadId: string;
  bots: Pick<Client<typeof Bots>, "activity">;
  card: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(interval);
  }, []);
  const panel = Workspace.usePanel();
  const snapshot = useObserve(bots.activity(threadId));
  const [error, setError] = useState("");
  const tasks = snapshot.data;
  if (!tasks)
    return snapshot.status === "error" ? (
      <p role="alert">Bot activity unavailable</p>
    ) : null;
  const ongoing = tasks.filter((t) => !finished(t));
  const past = tasks.filter(finished);
  function viewDetails() {
    const info = panel.getTabs().tabs.find((t) => t.detail.kind === "info");
    if (!info || !panel.selectTab(info.key))
      setError("Open Info to view task details.");
  }
  const button = card ? (
    <button type="button" className="bots-activity-link" onClick={viewDetails}>
      View details
    </button>
  ) : null;
  const line = (t: Task) => <TaskLine key={t.id} item={t} now={now} />;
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
              onClick={viewDetails}
            />
          )}
        />
      ) : (
        <div className="bots-activity">
          {ongoing.length ? (
            <Ui.InfoList
              items={ongoing}
              getKey={(t) => t.id}
              limit={5}
              renderItem={line}
            />
          ) : (
            <p>
              {past.length
                ? "No ongoing tasks"
                : "Ask your Bot in chat to track a task."}
            </p>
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
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </Ui.InfoSection>
  );
}
