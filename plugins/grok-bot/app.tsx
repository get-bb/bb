import { useEffect, useState } from "react";
import {
  Navigate,
  Shell,
  System,
  Threads,
  ThreadsView,
  Ui,
} from "@get-bb/plugin";
import {
  definePlugin,
  useObserve,
  useRefresh,
  useService,
} from "@get-bb/plugin/app";
import {
  THREAD_INFO_SECTION_GROUPS,
  type MessageMetadataProps,
} from "@get-bb/plugin/ui";
import { GrokBot } from "./contract";
import { Avatar, LiveAvatar } from "./src/character";
import { ChatMessage } from "./src/chat";
import "./src/grok-bot.css";

const providerId = "bb--grok-bot";

function useEnabled() {
  return (
    useObserve(useService(System).observe()).data?.experiments.grokBot === true
  );
}
function Settings() {
  return useEnabled() ? (
    <Account />
  ) : (
    <p>
      Turn on Grok Bot in Settings → Experiments to sign in and sync your bots.
    </p>
  );
}
export function Account() {
  const service = useService(GrokBot);
  const navigate = useService(Navigate);
  const status = useObserve(service.status());
  const links = useObserve(service.links());
  const directory = service.list();
  const { data: bots, status: directoryStatus } = useObserve(directory);
  const { refresh, refreshing } = useRefresh(directory);
  const [login, setLogin] = useState<{ url: string; code: string }>();
  const [adding, setAdding] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach Grok Bot.");
    } finally {
      setBusy(false);
    }
  }
  if (!status.data)
    return (
      <p>
        {status.status === "error"
          ? "Only the bb owner can connect Grok Bot."
          : "Checking connection…"}
      </p>
    );
  const { connected, waiting } = status.data;
  return (
    <section className="grok-bot-settings">
      <div>
        <strong>
          {connected ? "Grok Bot connected" : "Connect your Grok Bot account"}
        </strong>
        <p>
          {connected
            ? "Adding a bot imports its history and keeps it in sync. If you share the thread, viewers see that conversation and editors can ask the bot to use your connected tools."
            : "Use the account you sign in to Grok Bot with. bb gets its own sign-in and doesn’t read the desktop app’s."}
        </p>
      </div>
      {!connected && (
        <p>
          Experimental. Grok Bot has no public API, so this can stop working
          when it changes. The bb server stores this sign-in, which can use your
          whole account, and reads linked chats for new messages.
        </p>
      )}
      {waiting && login && !connected && (
        <div className="grok-bot-device">
          <a href={login.url} rel="noopener noreferrer" target="_blank">
            Open sign-in page ↗
          </a>
          <span>
            Check that it shows <code>{login.code}</code>
          </span>
        </div>
      )}
      {connected && (
        <div className="grok-bot-directory">
          {bots?.map((b) => {
            const link = links.data?.[b.id];
            const open = link && !link.archived && !link.error;
            const action =
              adding === b.id
                ? "Adding…"
                : link?.archived
                  ? "Restore"
                  : link?.error
                    ? "Retry sync"
                    : open
                      ? link.syncing
                        ? "Syncing…"
                        : "Open"
                      : "Add to threads";
            const state = link?.archived
              ? "Archived"
              : link?.error
                ? "Sync paused"
                : link?.syncing
                  ? "Syncing history…"
                  : link
                    ? "Linked"
                    : null;
            return (
              <div key={b.id} className="grok-bot-line">
                <span className="grok-bot-large">
                  <Avatar bot={b} />
                </span>
                <div className="grok-bot-identity">
                  <strong>{b.name}</strong>
                  <small>{[b.detail, state].filter(Boolean).join(" · ")}</small>
                  {link?.error && !link.archived && (
                    <p role="alert">{link.error}</p>
                  )}
                </div>
                <button
                  className="grok-bot-link"
                  data-linked={!!link}
                  type="button"
                  disabled={
                    busy || !!adding || !links.data || (open && link.syncing)
                  }
                  onClick={() => {
                    if (open) {
                      navigate.toThread(link.threadId);
                      return;
                    }
                    void run(async () => {
                      setAdding(b.id);
                      try {
                        await service.add(b.id);
                      } finally {
                        setAdding(undefined);
                      }
                    });
                  }}
                >
                  {action}
                </button>
              </div>
            );
          })}
          {!bots && directoryStatus !== "error" && <p>Loading bots…</p>}
          {directoryStatus === "error" && (
            <p role="alert">
              Could not load your bots. Check your account and refresh.
            </p>
          )}
          {bots?.length === 0 && <p>No bots found on this account.</p>}
        </div>
      )}
      <div className="grok-bot-buttons">
        {connected ? (
          <button
            type="button"
            disabled={busy || refreshing}
            onClick={() => void refresh()}
          >
            Refresh
          </button>
        ) : (
          !waiting && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setLogin(undefined);
                  setLogin(await service.connect());
                })
              }
            >
              Sign in
            </button>
          )
        )}
        {(connected || waiting) && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await service.disconnect();
                setLogin(undefined);
              })
            }
          >
            {connected ? "Disconnect" : "Cancel sign-in"}
          </button>
        )}
      </div>
      {(error || status.data.error) && (
        <p role="alert">{error || status.data.error}</p>
      )}
      {connected && <BbAccess />}
    </section>
  );
}
export function BbAccess() {
  const service = useService(GrokBot);
  const navigate = useService(Navigate);
  const source = service.bbAccess();
  const { data, status } = useObserve(source);
  const { refresh, refreshing } = useRefresh(source);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const waiting = data === "waiting";
  useEffect(() => {
    if (!waiting) return;
    const check = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 10_000);
    return () => {
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, [waiting, refresh]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change bb access.");
    } finally {
      setBusy(false);
    }
  }
  if (!data && status !== "error") return null;
  return (
    <div className="grok-bot-access">
      <strong>
        {data === "on" ? "Your bots can use bb" : "Let your bots use bb"}
      </strong>
      {status === "error" ? (
        <p role="alert">Couldn’t check access to bb.</p>
      ) : (
        <p>
          {waiting
            ? "Finish approving on your bb account page. Every bot on your account can then run anything in bb without asking, including terminals on all your machines."
            : data === "on"
              ? "Every bot on your account can run anything here, including terminals on all your machines. bb was added as Always allow, so they don’t ask first. You can change that in Grok Bot."
              : "Turns on bb connect and the MCP server, then adds bb to Grok Bot. This covers every bot on your account and gives full control of bb, including terminals on all your machines. bb is set to Always allow, so your bots won’t ask first. You can change that in Grok Bot."}
        </p>
      )}
      <div className="grok-bot-buttons">
        {status === "error" ? (
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            Retry
          </button>
        ) : (
          data !== "on" && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const { approvalUrl } = await service.setupBb();
                  if (approvalUrl) navigate.openUrl(approvalUrl);
                })
              }
            >
              {busy
                ? "Working…"
                : waiting
                  ? "Open approval page"
                  : "Connect to bb"}
            </button>
          )
        )}
        {(waiting || data === "on") && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await service.removeBb();
              })
            }
          >
            Remove access
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
function LinkedFace({ threadId, live }: { threadId: string; live: boolean }) {
  const service = useService(GrokBot);
  const { data } = useObserve(service.profile(threadId));
  const activity = useObserve(service.activity(threadId));
  return (
    <span className="grok-bot-face" title={data?.name ?? "Grok Bot"}>
      {live && data ? (
        <LiveAvatar bot={data} working={activity.data?.kind === "working"} />
      ) : (
        <Avatar bot={data} />
      )}
    </span>
  );
}
function Face({
  threadId,
  live = false,
}: {
  threadId?: string;
  live?: boolean;
}) {
  return useEnabled() && threadId ? (
    <LinkedFace threadId={threadId} live={live} />
  ) : (
    <Avatar />
  );
}
function ActiveThread({
  threadId,
  children,
}: {
  threadId: string;
  children: React.ReactNode;
}) {
  const enabled = useEnabled();
  const { data } = useObserve(useService(Threads).observe(threadId));
  return enabled && data?.providerId === providerId && data.archivedAt === null
    ? children
    : null;
}
function ReactionRow({ message }: MessageMetadataProps) {
  const { data } = useObserve(useService(GrokBot).reactions(message.threadId));
  const values = data?.[message.messageSeq];
  return values?.length ? (
    <span
      className="grok-bot-reactions"
      role="img"
      aria-label={"Reactions: " + values.join(" ")}
    >
      {values.join(" ")}
    </span>
  ) : null;
}
function Reactions({ message }: MessageMetadataProps) {
  return (
    <ActiveThread threadId={message.threadId}>
      <ReactionRow message={message} />
    </ActiveThread>
  );
}
export function Activity({
  threadId,
  working,
}: {
  threadId: string;
  working: boolean;
}) {
  const service = useService(GrokBot);
  const { data } = useObserve(service.activity(threadId));
  const profile = useObserve(service.profile(threadId));
  const media = useObserve(service.attachments(threadId));
  const latest = Object.values(media.data ?? {}).at(-1);
  if (data?.kind === "failed" && !working)
    return (
      <p className="grok-bot-failed" role="alert">
        Grok Bot couldn’t reply: {data.message}
      </p>
    );
  if (latest?.approval?.status === "pending") return null;
  return working || data ? (
    <div className="grok-bot-doing" role="status">
      <span>
        <Avatar bot={profile.data} mood="working" />
      </span>
      <span className="grok-bot-shimmer text-sm">
        {data?.kind === "working" ? data.label : "Thinking"}
      </span>
    </div>
  ) : null;
}
function Footer(props: { threadId: string; working: boolean }) {
  return (
    <ActiveThread threadId={props.threadId}>
      <Activity {...props} />
    </ActiveThread>
  );
}
function Recent({ threadId }: { threadId: string }) {
  const service = useService(GrokBot);
  const profile = useObserve(service.profile(threadId));
  const source = service.recent(threadId);
  const result = useObserve(source);
  const { refresh, refreshing } = useRefresh(source);
  if (!profile.data) return null;
  const name = profile.data.name;
  return (
    <Ui.InfoSection
      label="Recent messages"
      trailing={
        <button
          type="button"
          className="grok-bot-action"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          Refresh
        </button>
      }
    >
      <div className="grok-bot-recent">
        {result.data?.length
          ? [...result.data].reverse().map((m) => (
              <div key={m.id}>
                <small>
                  {m.mine ? "You" : name} · {new Date(m.at).toLocaleString()}
                </small>
                <p>{m.text}</p>
              </div>
            ))
          : result.status === "error"
            ? "History unavailable"
            : result.data
              ? "No messages yet"
              : "Loading…"}
      </div>
    </Ui.InfoSection>
  );
}
function Info({ threadId }: { threadId: string }) {
  return (
    <ActiveThread threadId={threadId}>
      <Recent key={threadId} threadId={threadId} />
    </ActiveThread>
  );
}
export default definePlugin({
  inject: [GrokBot, Navigate, System, Threads, Shell, ThreadsView, Ui],
  apply(ctx) {
    ctx.shell.settingsSection.add({
      id: "account",
      title: "Account",
      description: "Connect and sync your Grok Bot conversations.",
      component: Settings,
    });
    ctx.shell.agentPresentation.add({
      providerId,
      activity: "hidden",
      message: ChatMessage,
      timelineFooter: Footer,
      icon: ({ className, threadId }) => (
        <span className={className}>
          <Face threadId={threadId} />
        </span>
      ),
      threadHeader: ({ threadId }) => (
        <span className="grok-bot-header">
          <Face threadId={threadId} live />
        </span>
      ),
    });
    ctx.threadsView.messageMetadata.add({
      id: "reactions",
      placement: "above",
      component: Reactions,
    });
    ctx.threadsView.infoSection.add({
      id: "recent",
      group: THREAD_INFO_SECTION_GROUPS.related,
      order: -10,
      component: Info,
    });
  },
});
