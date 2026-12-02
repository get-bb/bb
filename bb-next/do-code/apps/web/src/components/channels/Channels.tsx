/**
 * do-code: the Channels side of the rail (docs/proposals/channels.md, sections 3 and 4; step 4).
 * The sidebar lists a team's channels and direct messages, heavier where something is unread and
 * numbered where a direct message or a mention waits; a place fills the page, its messages
 * oldest at the top; a thread opens beside it, by its address (`?thread=`). Read from the page's
 * store of the team's places (`createChannels`, channelsStore.ts). A mention of `@Agent` starts a
 * session on the thread, drawn inside it (ThreadBody, ChannelSession.tsx); the same thread is the
 * page's main column from the inbox (ChannelSessionColumn).
 */
import "./channels.css";

import { Button } from "@astryxdesign/core/Button";
import {
  DropdownMenu,
  DropdownMenuItem,
  type DropdownMenuItemData,
} from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { IconButton } from "@astryxdesign/core/IconButton";
import type { Channels, ChannelThreadView } from "@do-code/client/channels";
import {
  authorOf,
  type Channel,
  type ChannelMessage as Message,
  type ChannelSession,
  type Mentionable,
  type ThreadSummary,
} from "@do-code/protocol";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  LockIcon,
  MoreHorizontalIcon,
  SquarePenIcon,
  XIcon,
} from "~/lib/icons";
import { toastManager } from "~/toasts";
import { requestConfirmDialog } from "../../confirmDialog";
import type { ChatViewChannel } from "../ChatView";
import { PreviewPanelShell } from "../preview/PreviewPanelShell";
import { useAppSidebar } from "../shell/appSidebar";
import { ShellMain } from "../shell/ShellMain";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import type { PeopleWorkspace } from "../docode/people/store";
import { feedRows, otherIn, placeRows, type FeedRow, type PlaceRow } from "./channels.logic";
import {
  rememberTeam,
  teamPeople,
  useChannelsState,
  useChannelsTeam,
  useChannelThread,
  useChannelView,
  usePlaceLabel,
} from "./channelsStore";
import { ChannelComposer } from "./ChannelComposer";
import { NewChannelDialog, PickPersonDialog, PlaceNotesDialog } from "./ChannelDialogs";
import { ChannelMessage, PersonFace, useNow, type MessageContext } from "./ChannelMessage";
import {
  askForPanel,
  SessionHeadButtons,
  SessionLine,
  SessionNow,
  SessionPaused,
  SessionRequests,
  SessionWork,
  TakeoverRow,
  takePanel,
  useSessionModel,
  useSessionView,
  type SessionPanel,
} from "./ChannelSession";
import { startFailureOf } from "./session.logic";
import { STEP_DOWN, usePhoneSteps, useStepUp } from "./channelsPhone";
import { useSessionPlace } from "./SessionPlace";

/* ---------- which dialog is open: asked for by the sidebar and the empty page ---------- */

type DialogKind = "channel" | "direct" | null;
let dialogOpen: DialogKind = null;
const dialogListeners = new Set<() => void>();
const openDialog = (kind: DialogKind) => {
  dialogOpen = kind;
  for (const listener of [...dialogListeners]) listener();
};
const useDialog = () =>
  useSyncExternalStore(
    (listener) => {
      dialogListeners.add(listener);
      return () => void dialogListeners.delete(listener);
    },
    () => dialogOpen,
    () => null,
  );

/* ---------- where the person was ---------- */

const PLACE_KEY = "do-code:channels-place:";
const readPlace = (workspaceId: string) => {
  try {
    return window.localStorage.getItem(PLACE_KEY + workspaceId);
  } catch {
    return null;
  }
};
const rememberPlace = (workspaceId: string, channelId: string) => {
  try {
    window.localStorage.setItem(PLACE_KEY + workspaceId, channelId);
  } catch {
    // Private mode: the first place opens next time.
  }
};

const failed = (title: string) => (error: unknown) =>
  void toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : undefined,
  });

/** Whether the person is looking at this tab: shown, and with the keyboard. */
function useLooking(): boolean {
  const read = () => document.visibilityState === "visible" && document.hasFocus();
  const [looking, setLooking] = useState(read);
  useEffect(() => {
    const update = () => setLooking(read());
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, []);
  return looking;
}

/* ---------- the sidebar ---------- */

function TeamName(props: { team: PeopleWorkspace; teams: readonly PeopleWorkspace[] }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  if (props.teams.length < 2)
    return (
      <h2 className="ch-team" data-channels-team="">
        <span>{props.team.name}</span>
      </h2>
    );
  return (
    <DropdownMenu
      presentation="adaptive"
      isMenuOpen={open}
      onOpenChange={setOpen}
      menuWidth={220}
      renderTrigger={(trigger) => (
        <button {...trigger} type="button" className="ch-team" data-channels-team="">
          <span>{props.team.name}</span>
          <ChevronDownIcon className="size-3.5 flex-none text-(--faint)" />
        </button>
      )}
      items={props.teams.map((team) => ({
        id: team.id,
        label: team.name,
        onClick: () => {
          rememberTeam(team.id);
          void navigate({ to: "/channels" });
        },
      }))}
    />
  );
}

function SideRow(props: {
  row: PlaceRow;
  workspaceId: string;
  on: boolean;
  lead: ReactNode;
  phone: boolean;
}) {
  const { row } = props;
  return (
    <Link
      to="/channels/$workspaceId/$channelId"
      params={{ workspaceId: props.workspaceId, channelId: row.id }}
      // On a phone a place is a step down from the list (channelsPhone.ts).
      {...(props.phone ? { state: STEP_DOWN } : {})}
      className="ch-side-row"
      data-on={props.on ? "" : undefined}
      data-unread={row.unread && !props.on ? "" : undefined}
      data-channels-row={row.label}
      aria-current={props.on ? "page" : undefined}
    >
      <span className="ch-side-lead">{props.lead}</span>
      <span className="ch-side-label">{row.label}</span>
      {/* On the open place too: a mention in a thread there waits until the thread is read. */}
      {row.count > 0 ? (
        <span className="ch-count" data-channels-count={row.count}>
          {row.count}
        </span>
      ) : null}
    </Link>
  );
}

export function ChannelsSidebar() {
  const params = useParams({ strict: false }) as { workspaceId?: string; channelId?: string };
  const { ready, team, teams, store } = useChannelsTeam(params.workspaceId);
  const state = useChannelsState(store);
  const navigate = useNavigate();
  const dialog = useDialog();
  const [menu, setMenu] = useState(false);
  const { people, nameOf } = teamPeople(team);
  const phone = useAppSidebar().isMobile;
  const me = store?.me ?? "";
  const rows = placeRows(state.channels.values(), state.counts, me, nameOf);
  const open = (channel: Channel) =>
    navigate({
      to: "/channels/$workspaceId/$channelId",
      params: { workspaceId: channel.workspaceId, channelId: channel.id },
      ...(phone ? { state: STEP_DOWN } : {}),
    });
  // On a phone the rail's entries are at the foot of the drawer, as under the inbox.
  const foot = phone ? <SidebarChromeFooter /> : null;

  if (!ready)
    return (
      <>
        <SidebarChromeHeader>{null}</SidebarChromeHeader>
        <div className="flex-1" />
        {foot}
      </>
    );
  if (team === null)
    return (
      <>
        <SidebarChromeHeader>
          <h2 className="ch-team">
            <span>Channels</span>
          </h2>
        </SidebarChromeHeader>
        <div className="flex-1" />
        {foot}
      </>
    );
  const others = people.filter((person) => person.id !== me);
  return (
    <>
      <SidebarChromeHeader>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-1">
          <TeamName team={team} teams={teams} />
          <DropdownMenu
            presentation="adaptive"
            isMenuOpen={menu}
            onOpenChange={setMenu}
            alignment="end"
            menuWidth={200}
            renderTrigger={(trigger) => (
              <IconButton
                {...trigger}
                label="New message"
                tooltip="New message"
                variant="ghost"
                size="sm"
                icon={<SquarePenIcon className="size-4" />}
              />
            )}
            items={[
              { label: "New channel", onClick: () => openDialog("channel") },
              { label: "Direct message", onClick: () => openDialog("direct") },
            ]}
          />
        </div>
      </SidebarChromeHeader>
      <nav className="ch-side" aria-label="Channels" data-channels-sidebar="">
        <div className="ch-side-head">Channels</div>
        {rows.channels.length === 0 ? <div className="ch-side-empty">None yet</div> : null}
        {rows.channels.map((row) => (
          <SideRow
            key={row.id}
            row={row}
            workspaceId={team.id}
            on={row.id === params.channelId}
            lead={row.private ? <LockIcon className="size-3.5" /> : "#"}
            phone={phone}
          />
        ))}
        {rows.directs.length === 0 ? null : (
          <>
            <div className="ch-side-head">Direct messages</div>
            {rows.directs.map((row) => (
              <SideRow
                key={row.id}
                row={row}
                workspaceId={team.id}
                on={row.id === params.channelId}
                lead={<PersonFace userId={row.with ?? ""} name={row.label} size={20} />}
                phone={phone}
              />
            ))}
          </>
        )}
      </nav>
      {foot}
      {dialog === "channel" && store !== undefined ? (
        <NewChannelDialog
          close={() => openDialog(null)}
          create={(input) => store.create(input).then((made) => void open(made))}
        />
      ) : null}
      {dialog === "direct" && store !== undefined ? (
        <PickPersonDialog
          title="Direct message"
          people={others}
          empty="Nobody else is in this team yet. Invite someone in Settings, People."
          close={() => openDialog(null)}
          pick={(userId) => store.direct(userId).then((made) => void open(made))}
        />
      ) : null}
    </>
  );
}

/* ---------- a page with nothing chosen ---------- */

function NoTeam() {
  const navigate = useNavigate();
  return (
    <ShellMain>
      <div className="flex flex-1 items-center justify-center px-8 py-12" data-channels-no-team="">
        <EmptyState
          title="Channels are for a team"
          description="Your personal workspace has none. Make a team, or join one you were invited to, in Settings."
          actions={
            <Button
              label="Teams in Settings"
              variant="secondary"
              onClick={() => void navigate({ to: "/settings/people" })}
            />
          }
        />
      </div>
    </ShellMain>
  );
}

/** `/channels`: the place last open in the team, else its first; or how to have one. */
export function ChannelsIndexPage() {
  const { ready, team, store } = useChannelsTeam();
  const state = useChannelsState(store);
  const navigate = useNavigate();
  const { isMobile: phone, openMobile, setOpenMobile } = useAppSidebar();
  const me = store?.me ?? "";
  const target = useMemo(() => {
    if (team === null || state.status === "empty") return undefined;
    const last = readPlace(team.id);
    if (last !== null && state.channels.has(last)) return last;
    const rows = placeRows(state.channels.values(), state.counts, me, () => "");
    return (rows.channels.find((row) => row.member) ?? rows.channels[0] ?? rows.directs[0])?.id;
  }, [team, state, me]);
  useEffect(() => {
    // On a phone this page is the list: the sidebar's drawer, open (channelsPhone.ts).
    if (phone || team === null || target === undefined) return;
    void navigate({
      to: "/channels/$workspaceId/$channelId",
      params: { workspaceId: team.id, channelId: target },
      replace: true,
    });
  }, [phone, team, target, navigate]);
  const hasTeam = team !== null;
  useEffect(() => {
    if (phone && hasTeam) setOpenMobile(true);
  }, [phone, hasTeam, setOpenMobile]);
  // The list put away without a place chosen opens the place it was over, the last one open.
  const wasOpen = useRef(openMobile);
  const teamId = team?.id;
  useEffect(() => {
    const was = wasOpen.current;
    wasOpen.current = openMobile;
    if (!phone || !was || openMobile || teamId === undefined || target === undefined) return;
    // Put away by going elsewhere from its foot (Settings, the inbox), nothing is opened: a
    // moment later, once that move is written, the page is no longer the list.
    const timer = window.setTimeout(() => {
      if (window.location.pathname.replace(/\/$/u, "") !== "/channels") return;
      void navigate({
        to: "/channels/$workspaceId/$channelId",
        params: { workspaceId: teamId, channelId: target },
        state: STEP_DOWN,
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [phone, openMobile, teamId, target, navigate]);
  if (ready && team === null) return <NoTeam />;
  if (!ready || state.status === "empty" || target !== undefined) return <ShellMain />;
  return (
    <ShellMain>
      <div className="flex flex-1 items-center justify-center px-8 py-12">
        <EmptyState
          title="No channels yet"
          description={`Make the first channel ${team?.name ?? "the team"} talks in.`}
          actions={
            <Button label="New channel" variant="primary" onClick={() => openDialog("channel")} />
          }
        />
      </div>
    </ShellMain>
  );
}

/* ---------- a scrolling column of messages ---------- */

/**
 * Messages that stay at the bottom as new ones come unless the person scrolled away, and that
 * keep the person's place as older ones are put in above (`loadOlder`, asked for near the top).
 */
function Feed(props: {
  rows: readonly { key: string }[];
  children: ReactNode;
  top?: boolean;
  more?: boolean;
  loadOlder?: (() => Promise<void>) | undefined;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const loading = useRef(false);
  const before = useRef<{ first: string | undefined; height: number } | null>(null);
  // The oldest message drawn (a day line keeps its key when older messages of its day come).
  const first = props.rows.find((row) => !row.key.startsWith("day:"))?.key;

  const toBottom = () => {
    const feed = ref.current;
    if (feed !== null) feed.scrollTop = feed.scrollHeight;
  };
  useLayoutEffect(() => {
    const feed = ref.current;
    if (feed === null) return;
    const kept = before.current;
    if (kept !== null && kept.first !== first) {
      // Older messages came in above: what was in view stays where it was.
      feed.scrollTop += feed.scrollHeight - kept.height;
      before.current = null;
      return;
    }
    if (atBottom.current) toBottom();
  }, [props.rows, first]);
  useEffect(() => {
    const body = inner.current;
    if (body === null) return;
    // Words drawn late (code, pictures) keep the bottom in view while it was.
    const observer = new ResizeObserver(() => {
      if (atBottom.current) toBottom();
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const feed = ref.current;
    if (feed === null) return;
    atBottom.current = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
    if (feed.scrollTop < 160 && props.more && props.loadOlder !== undefined && !loading.current) {
      loading.current = true;
      before.current = { first, height: feed.scrollHeight };
      void props
        .loadOlder()
        .catch(() => {
          before.current = null;
        })
        .finally(() => {
          loading.current = false;
        });
    }
  };

  return (
    <div
      ref={ref}
      className="ch-feed"
      data-top={props.top ? "" : undefined}
      onScroll={onScroll}
      role="log"
      aria-label={props.label}
      data-channels-feed=""
    >
      <div ref={inner}>{props.children}</div>
    </div>
  );
}

function FeedRows(props: {
  rows: readonly FeedRow[];
  pending: ReadonlySet<string>;
  context: MessageContext;
  now: number;
  again: (message: Message) => Promise<unknown>;
}) {
  return props.rows.map((row) =>
    row.kind === "day" ? (
      <div key={row.key} className="ch-day">
        {row.label}
      </div>
    ) : (
      <ChannelMessage
        key={row.key}
        message={row.message}
        context={props.context}
        continued={row.continued}
        pending={props.pending.has(row.message.id)}
      >
        <StartFailed
          message={row.message}
          session={props.context.sessionOf?.(row.message) ?? row.message.session}
          me={props.context.me}
          now={props.now}
          pending={props.pending.has(row.message.id)}
          again={props.again}
        />
      </ChannelMessage>
    ),
  );
}

/* ---------- a place ---------- */

/** The name a place goes by: `# name`, or the other person's. */
function placeTitle(channel: Channel, me: string, nameOf: (userId: string) => string) {
  return channel.kind === "direct" ? nameOf(otherIn(channel, me)) : `# ${channel.name}`;
}

/** On a phone, the way back up: to the list from a place, to its place from a thread. */
function BackButton(props: { label: string; onClick: () => void }) {
  return (
    <IconButton
      label={`Back to ${props.label}`}
      variant="ghost"
      size="lg"
      icon={<ChevronLeftIcon className="size-5" />}
      onClick={props.onClick}
      data-channels-back=""
    />
  );
}

function PlaceHead(props: {
  channel: Channel;
  store: Channels;
  title: string;
  threadOpen: boolean;
  addPeople: () => void;
  /** On a phone: back to the list. */
  back?: (() => void) | undefined;
}) {
  const { channel, store } = props;
  const [menu, setMenu] = useState(false);
  const [notes, setNotes] = useState(false);
  const navigate = useNavigate();
  const member = channel.members.includes(store.me);
  return (
    <header className="ch-head">
      {props.back === undefined ? null : <BackButton label="Channels" onClick={props.back} />}
      <h1 data-channels-title="">
        {channel.kind === "channel" && channel.private ? (
          <>
            <LockIcon className="size-4 flex-none" />
            <span className="ch-title-words">{channel.name}</span>
          </>
        ) : (
          <span className="ch-title-words">{props.title}</span>
        )}
      </h1>
      {channel.description !== "" && !props.threadOpen && props.back === undefined ? (
        <span className="ch-about">{channel.description}</span>
      ) : null}
      <span className="flex-1" />
      {channel.kind === "channel" && !member ? (
        <Button
          label="Join"
          size="sm"
          variant="secondary"
          onClick={() => void store.join(channel.id).catch(failed("Could not join"))}
        />
      ) : null}
      <DropdownMenu
        presentation="adaptive"
        isMenuOpen={menu}
        onOpenChange={setMenu}
        alignment="end"
        menuWidth={200}
        renderTrigger={(trigger) => (
          <IconButton
            {...trigger}
            label="More"
            tooltip="More"
            variant="ghost"
            size={props.back === undefined ? "sm" : "lg"}
            icon={<MoreHorizontalIcon className="size-4" />}
          />
        )}
        items={[
          { label: "Notes", onClick: () => setNotes(true) },
          ...(channel.kind === "channel" && member && channel.private
            ? [{ label: "Add someone", onClick: props.addPeople }]
            : []),
          ...(channel.kind === "channel" && member
            ? [
                {
                  label: "Leave channel",
                  onClick: () =>
                    void store
                      .leave(channel.id)
                      .then(() => {
                        if (channel.private) void navigate({ to: "/channels" });
                      })
                      .catch(failed("Could not leave")),
                },
              ]
            : []),
        ]}
      />
      {notes ? (
        <PlaceNotesDialog
          workspaceId={channel.workspaceId}
          channelId={channel.id}
          close={() => setNotes(false)}
        />
      ) : null}
    </header>
  );
}

/** Whether the person may write in a place: a public channel is the team's, else its members'. */
const writesIn = (channel: Channel, me: string) =>
  (channel.kind === "channel" && !channel.private) || channel.members.includes(me);

/**
 * Under a message of the person's that asked for the agent and has no session: that it could not
 * start, why where the server said, and a way to try again (the message posted again under its
 * own id, which starts it once more).
 */
function StartFailed(props: {
  message: Message;
  session: ChannelSession | null;
  me: string;
  now: number;
  pending: boolean;
  again: (message: Message) => Promise<unknown>;
}) {
  const [trying, setTrying] = useState(false);
  const failure = startFailureOf({
    message: props.message,
    session: props.session,
    me: props.me,
    now: props.now,
    pending: props.pending,
  });
  if (failure === null) return null;
  return (
    <div className="ch-start-failed" role="status" data-channels-start-failed="">
      <span>The agent could not start{failure.reason === null ? "." : `: ${failure.reason}`}</span>
      <Button
        label="Try again"
        size="sm"
        variant="ghost"
        isDisabled={trying}
        onClick={() => {
          setTrying(true);
          void props
            .again(props.message)
            .catch(failed("Could not start the agent"))
            .finally(() => setTrying(false));
        }}
      />
    </div>
  );
}

/**
 * A thread: its message, its replies with the agent's session drawn among them (its work folded
 * above its words, what it does now, what it waits on), the line above the reply box and the box.
 * Beside its place (ThreadPanel), or as the page's main column from the inbox
 * (ChannelSessionColumn).
 */
function ThreadBody(props: {
  store: Channels;
  channel: Channel;
  rootId: string;
  /** The thread as the place's store follows it (`useChannelThread`). */
  view: ChannelThreadView | undefined;
  context: MessageContext;
  looking: boolean;
}) {
  const { store, channel, rootId, view } = props;
  const root = view?.root;
  const replies = view?.replies ?? [];
  const now = useNow();
  const rows = useMemo(() => feedRows(replies, now), [replies, now]);
  const member = channel.members.includes(store.me);
  // Reading a thread marks it read up to what is shown.
  useEffect(() => {
    if (view?.status !== "live" || !props.looking || !member) return;
    void store.markRead(channel.id, rootId).catch(() => {});
  }, [view?.status, replies.length, root?.seq, props.looking, member, store, channel.id, rootId]);
  const context = useMemo(() => ({ ...props.context, openThread: undefined }), [props.context]);
  const session = root === undefined ? null : (props.context.sessionOf?.(root) ?? root.session);
  const agentReplies = useMemo(
    () => replies.filter((one) => one.author.startsWith("agent:")).map((one) => one.id),
    [replies],
  );
  const sessionView = useSessionView(session, agentReplies);
  const canWrite = writesIn(channel, store.me);
  const sessionModel = useSessionModel(sessionView, store.me, canWrite);
  const startFailed = (message: Message) => (
    <StartFailed
      message={message}
      session={session}
      me={store.me}
      now={now}
      pending={view?.pending.has(message.id) ?? false}
      again={(one) => store.startAgain(one)}
    />
  );
  const workOf = (message: Message) => {
    if (sessionView === null || !message.author.startsWith("agent:")) return undefined;
    const key = sessionView.keyOfReply.get(message.id);
    const entries = (key === undefined ? undefined : sessionView.folded.before.get(key)) ?? [];
    const cards = (key === undefined ? undefined : sessionView.folded.cardsBefore.get(key)) ?? [];
    return entries.length === 0 && cards.length === 0 ? undefined : (
      <SessionWork
        sessionId={sessionView.id}
        entries={entries}
        cards={cards}
        workspaceRoot={sessionView.workspaceRoot}
      />
    );
  };
  return (
    <>
      {view?.status === "gone" ? (
        <div className="ch-feed" data-top="">
          <div className="ch-feed-note">This message is no longer here.</div>
        </div>
      ) : (
        <Feed rows={rows} top label="Replies">
          {root === undefined ? null : (
            <>
              <ChannelMessage message={root} context={context} small>
                {startFailed(root)}
              </ChannelMessage>
              <div className="ch-day" data-channels-reply-count={root.replyCount}>
                {root.replyCount === 1 ? "1 reply" : `${root.replyCount} replies`}
              </div>
              {rows.map((row) =>
                row.kind === "day" ? null : row.message.kind === "takeover" ? (
                  <TakeoverRow
                    key={row.key}
                    name={props.context.nameOf(authorOf(row.message.author).id)}
                    me={row.message.author === `person:${store.me}`}
                  />
                ) : (
                  <Fragment key={row.key}>
                    <ChannelMessage
                      message={row.message}
                      context={context}
                      continued={row.continued && !row.message.author.startsWith("agent:")}
                      pending={view?.pending.has(row.message.id) ?? false}
                      small
                      lead={workOf(row.message)}
                    >
                      {startFailed(row.message)}
                    </ChannelMessage>
                    {session?.heldBack === row.message.id ? (
                      <HeldBack
                        owner={
                          sessionView?.chat.summary?.ownerId == null
                            ? null
                            : props.context.nameOf(sessionView.chat.summary.ownerId)
                        }
                      />
                    ) : null}
                  </Fragment>
                ),
              )}
              {sessionView === null ? null : (
                <>
                  <SessionNow view={sessionView} small />
                  <SessionPaused
                    view={sessionView}
                    canWrite={canWrite}
                    place={channel.kind === "direct" ? null : `#${channel.name}`}
                    small
                  />
                  <SessionRequests
                    view={sessionView}
                    canWrite={canWrite}
                    me={store.me}
                    nameOf={props.context.nameOf}
                  />
                </>
              )}
            </>
          )}
        </Feed>
      )}
      {sessionView === null ? null : (
        <SessionLine
          view={sessionView}
          me={store.me}
          nameOf={props.context.nameOf}
          quiet={session?.quiet ?? false}
          canWrite={canWrite}
        />
      )}
      <ChannelComposer
        draftKey={`thread:${channel.id}:${rootId}`}
        placeholder="Reply"
        people={props.context.people}
        starts={session === null}
        {...(sessionModel === undefined ? {} : { session: sessionModel })}
        send={(text, choice, attachments) =>
          store.reply(channel.id, rootId, text, choice, attachments)
        }
      />
    </>
  );
}

/**
 * Under the first reply its session's payer kept from it (they keep the sessions they pay for to
 * themselves): said once, quietly.
 */
function HeldBack(props: { owner: string | null }) {
  const owner = props.owner?.split(/\s+/u)[0] || "Its payer";
  return (
    <div className="ch-held-back" data-channels-held-back="">
      Replies from others are not sent to the agent: {owner} keeps the sessions they pay for to
      their own replies.
    </div>
  );
}

/** Only replies that mention `@Agent` reach a thread's session, or every reply: a menu's row. */
function quietItem(props: {
  store: Channels;
  channel: Channel;
  root: Message;
  session: ChannelSession;
  /** In a phone's sheet, a description short enough for its one line. */
  short?: boolean;
}): DropdownMenuItemData {
  const { session } = props;
  return {
    label: "Only when mentioned",
    description: props.short
      ? "Only replies that mention @Agent reach it"
      : "Replies reach the agent only when they mention @Agent",
    endContent: session.quiet ? <CheckIcon className="size-4" /> : null,
    onClick: () =>
      void props.store
        .setQuiet(props.channel.id, props.root.id, !session.quiet)
        .catch(failed("Could not change it")),
  };
}

/** The thread's "more" menu: only replies that mention `@Agent` reach its session, or every reply. */
function ThreadMenu(props: {
  store: Channels;
  channel: Channel;
  root: Message | undefined;
  session: ChannelSession | null;
}) {
  const [open, setOpen] = useState(false);
  const { session } = props;
  if (session === null || props.root === undefined || !writesIn(props.channel, props.store.me))
    return null;
  const root = props.root;
  return (
    <DropdownMenu
      isMenuOpen={open}
      onOpenChange={setOpen}
      alignment="end"
      menuWidth={240}
      renderTrigger={(trigger) => (
        <IconButton
          {...trigger}
          label="More"
          tooltip="More"
          variant="ghost"
          size="sm"
          icon={<MoreHorizontalIcon className="size-4" />}
        />
      )}
    >
      {open ? (
        <DropdownMenuItem
          {...quietItem({ store: props.store, channel: props.channel, root, session })}
        />
      ) : null}
    </DropdownMenu>
  );
}

/**
 * A thread: beside its place on a wide screen, closed by its X; on a phone in the place's stead,
 * with a way back to it (`back`), the diff in its head and the rest in its "more" menu.
 */
function ThreadPanel(props: {
  store: Channels;
  channel: Channel;
  rootId: string;
  title: string;
  context: MessageContext;
  close: () => void;
  looking: boolean;
  back?: (() => void) | undefined;
}) {
  const { store, channel, rootId } = props;
  const navigate = useNavigate();
  // The thread's message, as the place's store keeps it (for its session and its menu).
  const view = useChannelThread(store, channel.id, rootId);
  const root = view?.root;
  const session = root === undefined ? null : (props.context.sessionOf?.(root) ?? root.session);
  // The diff, the terminal and the preview are the app's panels for the session, beside it as
  // the page's main column (on a phone, the app's sheet over it).
  const openPanel = (panel: SessionPanel) => {
    if (session === null) return;
    askForPanel(session.id, panel);
    void navigate({ to: "/$threadId", params: { threadId: session.id } });
  };
  if (props.back !== undefined)
    return (
      <section
        className="ch-surface ch-thread-phone"
        aria-label="Thread"
        data-channels-thread={rootId}
      >
        <header className="ch-head">
          <BackButton label={props.title.replace("# ", "#")} onClick={props.back} />
          <h1>Thread</h1>
          <span className="ch-about">{props.title}</span>
          <span className="flex-1" />
          {session === null ? null : (
            <SessionHeadButtons
              sessionId={session.id}
              open={openPanel}
              compact
              menu={
                root !== undefined && writesIn(channel, store.me)
                  ? [quietItem({ store, channel, root, session, short: true })]
                  : []
              }
            />
          )}
        </header>
        <ThreadBody
          store={store}
          channel={channel}
          rootId={rootId}
          view={view}
          context={props.context}
          looking={props.looking}
        />
      </section>
    );
  return (
    <aside className="ch-surface ch-beside" aria-label="Thread" data-channels-thread={rootId}>
      <header className="ch-head">
        <h1>Thread</h1>
        <span className="ch-about">{props.title}</span>
        <span className="flex-1" />
        {session === null ? null : <SessionHeadButtons sessionId={session.id} open={openPanel} />}
        <ThreadMenu store={store} channel={channel} root={root} session={session} />
        <IconButton
          label="Close thread"
          tooltip="Close"
          variant="ghost"
          size="sm"
          icon={<XIcon className="size-4" />}
          onClick={props.close}
        />
      </header>
      <ThreadBody
        store={store}
        channel={channel}
        rootId={rootId}
        view={view}
        context={props.context}
        looking={props.looking}
      />
    </aside>
  );
}

/** What a message needs from around it, in a place or one of its threads. */
function useMessageContext(input: {
  store: Channels | undefined;
  channelId: string;
  people: readonly Mentionable[];
  nameOf: (userId: string) => string;
  sessions: ReadonlyMap<string, ChannelSession | null>;
  openRootId?: string | undefined;
  openThread?: ((message: Message) => void) | undefined;
}): MessageContext {
  const { store, channelId } = input;
  return {
    me: store?.me ?? "",
    people: input.people,
    nameOf: input.nameOf,
    openRootId: input.openRootId,
    openThread: input.openThread,
    sessionOf: (message) => input.sessions.get(message.id) ?? message.session,
    react: (message, emoji, on) => {
      if (store === undefined) return;
      void (
        on ? store.react(channelId, message.id, emoji) : store.unreact(channelId, message.id, emoji)
      ).catch(failed("Could not react"));
    },
    edit: (message, text) =>
      store === undefined
        ? Promise.resolve()
        : store.edit(channelId, message.id, text).catch(failed("Could not edit")),
    remove: (message) => {
      if (store === undefined) return;
      void (
        requestConfirmDialog("Delete this message?", { variant: "destructive" }) ??
        Promise.resolve(true)
      ).then((yes) => {
        if (yes) void store.delete(channelId, message.id).catch(failed("Could not delete"));
      });
    },
  };
}

/**
 * A session on a place's thread, opened from the inbox: the thread as the page's main column
 * (the message, its replies and the session, as beside its place), under the session's title
 * (ChatView's header, ThreadPlace links back to the thread beside its place). Drawn by ChatView in
 * place of its timeline and composer, which keeps the session's panels beside it.
 */
export function ChannelSessionColumn(props: {
  workspaceId: string;
  channelId: string;
  messageId: string;
  sessionId: string;
  panels: { readonly open: (panel: SessionPanel) => void };
}) {
  const { workspaceId, channelId, messageId } = props;
  const { team, store } = useChannelsTeam(workspaceId);
  const state = useChannelsState(store);
  const looking = useLooking();
  const { people, nameOf } = useMemo(() => teamPeople(team), [team]);
  const channel = state.channels.get(channelId);
  const view = useChannelThread(store, channelId, messageId);
  const context = useMessageContext({
    store,
    channelId,
    people,
    nameOf,
    sessions: state.sessions,
  });
  const open = props.panels.open;
  useEffect(() => {
    const asked = takePanel(props.sessionId);
    if (asked !== undefined) open(asked);
  }, [props.sessionId, open]);
  if (store === undefined || channel === undefined)
    return <section className="ch-surface ch-thread-full" data-channels-session-column="" />;
  return (
    <section
      className="ch-surface ch-thread-full"
      aria-label="Thread"
      data-channels-session-column={messageId}
      data-channels-thread={messageId}
    >
      <ThreadBody
        store={store}
        channel={channel}
        rootId={messageId}
        view={view}
        context={context}
        looking={looking}
      />
    </section>
  );
}

/** Where the width of a thread beside its place is remembered, the same for every place. */
const THREAD_WIDTH_KEY = "do-code:channels-thread-width";
const THREAD_DEFAULT_WIDTH = 480;
/** The least a place keeps beside a thread, wide enough for a message to read. */
const PLACE_MIN_WIDTH = 440;

/** `/channels/$workspaceId/$channelId`, with `?thread=` for a thread open beside it. */
export function ChannelsPlacePage(props: {
  workspaceId: string;
  channelId: string;
  thread: string | undefined;
}) {
  const { workspaceId, channelId, thread } = props;
  const { ready, team, store } = useChannelsTeam(workspaceId);
  const state = useChannelsState(store);
  const { view, loadOlder } = useChannelView(store, channelId);
  const navigate = useNavigate();
  const looking = useLooking();
  const now = useNow();
  const [adding, setAdding] = useState(false);
  const { isMobile: phone, openMobile, setOpenMobile } = useAppSidebar();
  const here = usePhoneSteps({ phone, workspaceId, channelId, thread });
  const stepUp = useStepUp();
  const { people, nameOf } = useMemo(() => teamPeople(team), [team]);
  const me = store?.me ?? "";
  const channel = state.channels.get(channelId) ?? view?.channel;
  const messages = view?.messages ?? [];
  const rows = useMemo(() => feedRows(messages, now), [messages, now]);
  const mark = state.counts.get(channelId);
  const sessions = state.sessions;

  useEffect(() => {
    rememberTeam(workspaceId);
    rememberPlace(workspaceId, channelId);
  }, [workspaceId, channelId]);

  // Reading a place marks it read up to what is shown, at once and as more comes.
  const shownSeq = messages.reduce(
    (top, one) => (one.seq > top && one.n !== Number.MAX_SAFE_INTEGER ? one.seq : top),
    0,
  );
  const marked = mark !== undefined;
  const unread = mark?.unread ?? 0;
  const read = mark?.read ?? 0;
  useEffect(() => {
    if (store === undefined || view?.status !== "live" || !looking || !marked) return;
    if (unread === 0 && read >= shownSeq) return;
    void store.markRead(channelId).catch(() => {});
  }, [store, view?.status, looking, marked, unread, read, shownSeq, channelId]);

  const openThread = (message: Message) =>
    void navigate({
      to: "/channels/$workspaceId/$channelId",
      params: { workspaceId, channelId },
      search: { thread: message.id },
      // On a phone a thread is a step down from its place (channelsPhone.ts).
      ...(phone ? { state: STEP_DOWN } : {}),
    });
  const closeThread = () =>
    void navigate({ to: "/channels/$workspaceId/$channelId", params: { workspaceId, channelId } });
  const toList = () => void navigate({ to: "/channels" });

  // On a phone the list is the drawer at `/channels`: a place opened from it puts it away, and
  // the drawer opened over a place or a thread (its toggle, a swipe) goes back up to it.
  useEffect(() => {
    if (phone) setOpenMobile(false);
  }, [phone, channelId, setOpenMobile]);
  const wasOpen = useRef(openMobile);
  useEffect(() => {
    const was = wasOpen.current;
    wasOpen.current = openMobile;
    if (phone && here && openMobile && !was) stepUp(thread === undefined ? 1 : 2, toList);
  });

  const context = useMessageContext({
    store,
    channelId,
    people,
    nameOf,
    sessions,
    openRootId: thread,
    openThread,
  });

  if (ready && team === null) return <NoTeam />;
  if (store === undefined || (view?.status !== "gone" && channel === undefined))
    return <ShellMain />;
  if (view?.status === "gone" || channel === undefined)
    return (
      <ShellMain>
        <div className="flex flex-1 items-center justify-center px-8 py-12">
          <EmptyState
            title="Not here"
            description="This place was not found, or you are no longer in it."
            actions={
              <Button
                label="Back to channels"
                variant="secondary"
                onClick={() => void navigate({ to: "/channels" })}
              />
            }
          />
        </div>
      </ShellMain>
    );
  const title = placeTitle(channel, me, nameOf);
  const members = people.filter((person) => !channel.members.includes(person.id));
  const adder = adding ? (
    <PickPersonDialog
      title={`Add someone to ${channel.name}`}
      people={members}
      empty="Everyone in the team is in it."
      close={() => setAdding(false)}
      pick={(userId) => store.addMember(channelId, userId)}
    />
  ) : null;
  const feed = (
    <Feed
      rows={rows}
      more={view?.more ?? false}
      loadOlder={loadOlder}
      label={`Messages in ${title}`}
    >
      {view?.status === "live" && rows.length === 0 ? (
        <div className="ch-feed-note">
          {channel.kind === "direct"
            ? `This is the start of your messages with ${title}.`
            : `This is the start of #${channel.name}.`}
        </div>
      ) : null}
      <FeedRows
        rows={rows}
        pending={view?.pending ?? new Set()}
        context={context}
        now={now}
        again={(message) => store.startAgain(message)}
      />
    </Feed>
  );
  const composer = (
    <ChannelComposer
      draftKey={`place:${channelId}`}
      placeholder={
        channel.kind === "direct"
          ? `Message ${nameOf(otherIn(channel, me)).split(" ")[0]}`
          : `Message ${title.replace("# ", "#")}`
      }
      people={people}
      // A phone's keyboard comes up only when the person asks for it.
      autoFocus={thread === undefined && !phone}
      starts
      send={(text, choice, attachments) => store.post(channelId, text, choice, attachments)}
    />
  );
  // On a phone one column: the place, and a thread in its stead, over it, with the place kept
  // where it was scrolled to underneath.
  if (phone)
    return (
      <>
        <ShellMain className="ch-phone">
          <section
            className="ch-surface ch-place"
            data-channels-place={channel.kind === "direct" ? title : channel.name}
            inert={thread !== undefined}
            aria-hidden={thread !== undefined ? true : undefined}
          >
            <PlaceHead
              channel={channel}
              store={store}
              title={title}
              threadOpen={thread !== undefined}
              addPeople={() => setAdding(true)}
              back={() => stepUp(1, toList)}
            />
            {feed}
            {composer}
          </section>
          {thread === undefined ? null : (
            <ThreadPanel
              key={thread}
              store={store}
              channel={channel}
              rootId={thread}
              title={title}
              context={context}
              close={closeThread}
              back={() => stepUp(1, closeThread)}
              looking={looking}
            />
          )}
        </ShellMain>
        {adder}
      </>
    );
  return (
    <>
      <ShellMain className="flex-row">
        <section
          className="ch-surface ch-place"
          data-channels-place={channel.kind === "direct" ? title : channel.name}
        >
          <PlaceHead
            channel={channel}
            store={store}
            title={title}
            threadOpen={thread !== undefined}
            addPeople={() => setAdding(true)}
          />
          {feed}
          {composer}
        </section>
        {/* The thread on the place's own surface, past one hairline that is the drag handle: the
            app's right panel (PreviewPanelShell), its width remembered for every place. */}
        {thread === undefined ? null : (
          <PreviewPanelShell
            mode="inline"
            widthStorageKey={THREAD_WIDTH_KEY}
            defaultWidth={THREAD_DEFAULT_WIDTH}
            siblingMinWidth={PLACE_MIN_WIDTH}
          >
            <ThreadPanel
              key={thread}
              store={store}
              channel={channel}
              rootId={thread}
              title={title}
              context={context}
              close={closeThread}
              looking={looking}
            />
          </PreviewPanelShell>
        )}
      </ShellMain>
      {adder}
    </>
  );
}

/**
 * What ChatView draws for a session on a place's thread (`ChatViewChannel`): the thread as the
 * page's main column, and the session's three buttons in its header. Undefined for any other.
 */
export function useChannelSessionView(
  threadId: string | null,
  place: { readonly workspaceId: string; readonly channel: ThreadSummary["channel"] } | undefined,
): ChatViewChannel | undefined {
  const summary = place;
  // On a phone the diff alone in the header, the terminal and the preview in its "more" menu.
  const phone = useAppSidebar().isMobile;
  const workspaceId = summary?.workspaceId;
  const channelId = summary?.channel?.id;
  const messageId = summary?.channel?.messageId;
  return useMemo(
    () =>
      threadId === null ||
      workspaceId === undefined ||
      channelId === undefined ||
      messageId === undefined
        ? undefined
        : {
            body: (panels) => (
              <ChannelSessionColumn
                workspaceId={workspaceId}
                channelId={channelId}
                messageId={messageId}
                sessionId={threadId}
                panels={panels}
              />
            ),
            head: (panels) =>
              phone ? (
                <PhoneSessionHead sessionId={threadId} open={panels.open} />
              ) : (
                <SessionHeadButtons sessionId={threadId} open={panels.open} />
              ),
          },
    [threadId, workspaceId, channelId, messageId, phone],
  );
}

/**
 * On a phone, the head of a session on a place's thread opened from the inbox: one "more" menu
 * with its diff, terminal and preview, and the way to the thread in its place, whose name has no
 * room after the title there.
 */
function PhoneSessionHead(props: { sessionId: string; open: (panel: SessionPanel) => void }) {
  const navigate = useNavigate();
  const place = useSessionPlace(props.sessionId);
  const label = usePlaceLabel(place?.workspaceId, place?.channel);
  return (
    <SessionHeadButtons
      sessionId={props.sessionId}
      open={props.open}
      compact="menu"
      menu={
        place === undefined || label === null
          ? []
          : [
              {
                label: `Open in ${label}`,
                onClick: () =>
                  void navigate({
                    to: "/channels/$workspaceId/$channelId",
                    params: { workspaceId: place.workspaceId, channelId: place.channel.id },
                    search: { thread: place.channel.messageId },
                  }),
              },
            ]
      }
    />
  );
}
