// A prototype of channels in Do Code: made-up data, no server. It is drawn with the app's own
// stylesheet and Astryx's controls. Screens are chosen by the hash; `?dark` draws it dark.
import "@fontsource-variable/inter"
import "../../index.css"
import "./prototype.css"

import { Button } from "@astryxdesign/core/Button"
import { IconButton } from "@astryxdesign/core/IconButton"
import { Theme } from "@astryxdesign/core/theme"
import { neutralTheme } from "@astryxdesign/theme-neutral/built"
import { type ReactNode, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"

import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CornerDownLeftIcon,
  FileDiffIcon,
  GitPullRequestIcon,
  GlobeIcon,
  InboxIcon,
  LoaderCircleIcon,
  LockIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  TerminalIcon,
  XIcon,
} from "~/lib/icons"

type View =
  | "channel"
  | "talk"
  | "session"
  | "paused"
  | "solo"
  | "dm"
  | "inbox"
  | "inbox-session"
  | "inbox-paused"
  | "inbox-solo"
const VIEWS: ReadonlyArray<[View, string]> = [
  ["inbox", "Inbox"],
  ["inbox-solo", "Solo session"],
  ["channel", "Channel"],
  ["talk", "People thread"],
  ["session", "Thread with the agent"],
  ["paused", "Take over"],
  ["dm", "Direct message"],
]
const go = (view: View) => () => {
  location.hash = view
}

const PEOPLE = {
  ada: ["Ada Lovelace", "AL"],
  grace: ["Grace Hopper", "GH"],
  lin: ["Lin Tran", "LT"],
  you: ["Sawyer Hood", "SH"],
} as const
type Person = keyof typeof PEOPLE
type Who = Person | "do"
const nameOf = (who: Who) => (who === "do" ? "Agent" : PEOPLE[who][0])

function Face({ who, size = 36 }: { who: Who; size?: number }) {
  return (
    <span
      className="face"
      data-who={who}
      style={{ width: size, height: size, fontSize: Math.max(9, size * 0.36) }}
    >
      {who === "do" ? (
        <BotIcon style={{ width: size * 0.56, height: size * 0.56 }} />
      ) : (
        PEOPLE[who][1]
      )}
    </span>
  )
}

const At = ({ children }: { children: ReactNode }) => <span className="at">@{children}</span>
const Code = ({ children }: { children: ReactNode }) => <code className="code">{children}</code>

function Reactions({ items }: { items: ReadonlyArray<[string, number, boolean?]> }) {
  return (
    <div className="reactions">
      {items.map(([emoji, count, mine]) => (
        <button key={emoji} type="button" className="reaction" data-mine={mine ? "" : undefined}>
          <span className="emoji">{emoji}</span>
          {count}
        </button>
      ))}
    </div>
  )
}

/** The line under a message that has replies: who is in the thread, and how it stands. */
function Replies(props: {
  to: View
  open?: boolean
  faces: ReadonlyArray<Who>
  count: number
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="replies"
      data-open={props.open ? "" : undefined}
      onClick={go(props.to)}
    >
      <span className="flex items-center gap-1">
        {props.faces.map((who) => (
          <Face key={who} who={who} size={20} />
        ))}
      </span>
      <span className="font-semibold">
        {props.count} {props.count === 1 ? "reply" : "replies"}
      </span>
      <span className="replies-state">{props.children}</span>
    </button>
  )
}

function Message(props: { who: Who; time: string; small?: boolean; children: ReactNode }) {
  return (
    <article className="message">
      <Face who={props.who} size={props.small ? 32 : 36} />
      <div className="min-w-0 flex-1">
        <header className="message-head">
          <span className="font-semibold">{nameOf(props.who)}</span>
          <time>{props.time}</time>
        </header>
        <div className="message-body">{props.children}</div>
      </div>
    </article>
  )
}

/** What the agent did before it spoke, folded to one line. */
function Work({ children }: { children: ReactNode }) {
  return (
    <button type="button" className="work">
      {children}
    </button>
  )
}

function PullRequest({
  number,
  title,
  added,
  removed,
}: {
  number: number
  title: string
  added: number
  removed: number
}) {
  return (
    <a className="pull-request" href="#session">
      <GitPullRequestIcon className="size-4 flex-none" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <span className="text-muted-foreground">#{number}</span>
      <span className="diffstat">
        <span data-kind="add">+{added}</span> <span data-kind="del">−{removed}</span>
      </span>
    </a>
  )
}

function Composer({
  placeholder,
  text,
  model,
}: {
  placeholder: string
  text?: ReactNode
  model?: string | undefined
}) {
  return (
    <div className="composer">
      <div className="composer-text">
        {text ?? <span className="text-(--placeholder)">{placeholder}</span>}
      </div>
      <div className="flex items-center gap-1">
        <IconButton
          label="Attach"
          variant="ghost"
          size="sm"
          icon={<PlusIcon className="size-4" />}
        />
        {model ? (
          <Button
            label={model}
            variant="ghost"
            size="sm"
            endContent={<ChevronDownIcon className="size-3.5" />}
          />
        ) : null}
        <span className="flex-1" />
        <IconButton
          label="Send"
          variant={text ? "primary" : "ghost"}
          size="sm"
          icon={<CornerDownLeftIcon className="size-4" />}
        />
      </div>
    </div>
  )
}

/* ---------- the rail and the sidebar it picks ---------- */

const inInbox = (view: View) => view.startsWith("inbox") || view === "solo"

function Rail({ view }: { view: View }) {
  const tab = (label: string, icon: ReactNode, on: boolean, to: View, count: number) => (
    <span className="rail-tab" data-on={on ? "" : undefined}>
      <IconButton label={label} tooltip={label} variant="ghost" icon={icon} onClick={go(to)} />
      {count ? <span className="rail-count">{count}</span> : null}
    </span>
  )
  return (
    <nav className="rail" aria-label="App">
      {tab("Inbox", <InboxIcon className="size-[18px]" />, inInbox(view), "inbox", 2)}
      {tab(
        "Channels",
        <MessagesSquareIcon className="size-[18px]" />,
        !inInbox(view),
        "channel",
        1,
      )}
      <span className="flex-1" />
      <IconButton
        label="Search"
        tooltip="Search"
        variant="ghost"
        icon={<SearchIcon className="size-[18px]" />}
      />
      <IconButton
        label="Settings"
        tooltip="Settings"
        variant="ghost"
        icon={<SettingsIcon className="size-[18px]" />}
      />
      <span className="mt-1">
        <Face who="you" size={28} />
      </span>
    </nav>
  )
}

function Sidebar({ view }: { view: View }) {
  if (inInbox(view)) return <Inbox view={view} />
  return (
    <aside className="sidebar">
      <div className="side-top">
        <button type="button" className="team">
          Joiners <ChevronDownIcon className="size-3.5 text-(--faint)" />
        </button>
        <IconButton
          label="New message"
          variant="ghost"
          size="sm"
          icon={<SquarePenIcon className="size-4" />}
        />
      </div>
      <ChannelList view={view} />
    </aside>
  )
}

function ChannelList({ view }: { view: View }) {
  const inChannel = view === "channel" || view === "talk" || view === "session" || view === "paused"
  const row = (o: {
    to: View
    on?: boolean | undefined
    unread?: number | undefined
    lead: ReactNode
    label: string
  }) => (
    <button
      key={o.label}
      type="button"
      className="side-row"
      data-on={o.on ? "" : undefined}
      data-unread={o.unread ? "" : undefined}
      onClick={go(o.to)}
    >
      <span className="side-lead">{o.lead}</span>
      <span className="min-w-0 flex-1 truncate">{o.label}</span>
      {o.unread && o.unread > 0 ? <span className="count">{o.unread}</span> : null}
    </button>
  )
  const channel = (
    name: string,
    o: { on?: boolean | undefined; unread?: number | undefined; locked?: boolean } = {},
  ) =>
    row({
      to: "channel",
      lead: o.locked ? <LockIcon className="size-3.5" /> : "#",
      label: name,
      ...o,
    })
  const person = (who: Person, o: { on?: boolean | undefined; unread?: number | undefined } = {}) =>
    row({ to: "dm", lead: <Face who={who} size={22} />, label: nameOf(who), ...o })
  return (
    <>
      <div className="side-head">Channels</div>
      {channel("general")}
      {channel("storefront", { on: inChannel })}
      {channel("api-gateway", { unread: -1 })}
      {channel("pricing")}
      {channel("releases", { unread: -1 })}
      {channel("security-review", { locked: true })}
      <div className="side-head">Direct messages</div>
      {person("ada", { on: view === "dm", unread: view === "dm" ? undefined : 1 })}
      {person("grace")}
      {person("lin")}
    </>
  )
}

/* ---------- a place: a channel or a direct message ---------- */

function Place(props: {
  title: ReactNode
  about?: string | undefined
  children: ReactNode
  composer: ReactNode
}) {
  return (
    <section className="surface flex-1">
      <header className="surface-head">
        <h1>{props.title}</h1>
        {props.about ? <span className="about">{props.about}</span> : null}
        <span className="flex-1" />
        <IconButton
          label="More"
          variant="ghost"
          size="sm"
          icon={<MoreHorizontalIcon className="size-4" />}
        />
      </header>
      <div className="feed">{props.children}</div>
      <div className="dock">{props.composer}</div>
    </section>
  )
}

function Channel({ open }: { open: View | null }) {
  return (
    <Place
      title="# storefront"
      about={open ? undefined : "Checkout, cart and the product pages"}
      composer={
        <Composer
          placeholder="Message #storefront"
          text={
            open ? undefined : (
              <>
                <At>Agent</At> the cart badge shows 0 after a refresh, can you look?
              </>
            )
          }
          model={open ? undefined : "Opus 5.5 high"}
        />
      }
    >
      <div className="day">Yesterday</div>
      <Message who="lin" time="4:12 PM">
        <p>
          Cart totals are off by a cent on orders with three or more discounted items. Rounding per
          line instead of on the sum, I think.
        </p>
        <Replies to="channel" faces={["ada", "lin"]} count={4}>
          Last reply yesterday
        </Replies>
      </Message>
      <Message who="ada" time="4:40 PM">
        <p>
          Release branch for 2.4 is cut. Anything that has to be in it goes through me from here.
        </p>
        <Reactions items={[["👍", 3, true]]} />
      </Message>
      <div className="day">Today</div>
      <Message who="grace" time="10:02">
        <p>
          The checkout test flaked on Safari again. Third time this week, and it blocked the 2.4
          release branch.
        </p>
        <Reactions items={[["😩", 2, true]]} />
        <Replies to="talk" open={open === "talk"} faces={["lin", "grace"]} count={3}>
          Last reply 10:09
        </Replies>
      </Message>
      <Message who="ada" time="10:04">
        <p>
          <At>Agent</At> can you find out why <Code>checkout.spec.ts</Code> flakes on Safari? Don’t
          touch the retry config.
        </p>
        <Replies to="session" open={open === "session"} faces={["do", "grace", "lin"]} count={6}>
          <span className="shimmer">Agent is working</span>
        </Replies>
      </Message>
      <Message who="lin" time="10:15">
        <p>
          <At>Agent</At> bump Playwright to 1.60 in this repo. Separate PR please.
        </p>
        <Replies to="paused" open={open === "paused"} faces={["do"]} count={2}>
          <span className="text-warning-foreground">Paused, needs someone to pay</span>
        </Replies>
      </Message>
      <Message who="grace" time="10:20">
        <p>Lunch at 12:30? The noodle place is back open.</p>
        <Reactions
          items={[
            ["👍", 2],
            ["🍜", 1, true],
          ]}
        />
      </Message>
    </Place>
  )
}

function DirectMessage() {
  return (
    <Place title="Ada Lovelace" composer={<Composer placeholder="Message Ada" />}>
      <div className="day">Today</div>
      <Message who="ada" time="9:41">
        <p>Are you around this afternoon to go over the 2.4 release list?</p>
      </Message>
      <Message who="you" time="9:44">
        <p>Yes, after 2. I still need to look at the pricing cache change before it goes in.</p>
        <Reactions items={[["👍", 1]]} />
      </Message>
      <Message who="ada" time="10:22">
        <p>
          Good. <At>Agent</At> list what merged into <Code>release/2.4</Code> since Monday, grouped
          by area.
        </p>
        <Replies to="dm" faces={["do"]} count={1}>
          Agent finished
        </Replies>
      </Message>
    </Place>
  )
}

/* ---------- a thread, beside its place ---------- */

function Thread(props: {
  place: string
  title?: string
  full?: boolean
  closeTo?: View
  /** Beside the inbox: nothing to close, and nothing to share. */
  pinned?: boolean
  session?: {
    state: ReactNode
    model: string
    payer: string
    diff?: [number, number]
    stop?: boolean
  }
  placeholder?: string
  children: ReactNode
}) {
  return (
    <section className={props.full ? "surface thread-full flex-1" : "surface thread"}>
      <header className="surface-head">
        <h1>{props.title ?? "Thread"}</h1>
        <span className="about">{props.place}</span>
        <span className="flex-1" />
        {props.session ? (
          <>
            {props.session.diff ? (
              <Button
                label={`+${props.session.diff[0]} −${props.session.diff[1]}`}
                variant="ghost"
                size="sm"
                tooltip="Diff"
                icon={<FileDiffIcon className="size-4" />}
              />
            ) : null}
            <IconButton
              label="Terminal"
              variant="ghost"
              size="sm"
              icon={<TerminalIcon className="size-4" />}
            />
            <IconButton
              label="Preview"
              variant="ghost"
              size="sm"
              icon={<GlobeIcon className="size-4" />}
            />
          </>
        ) : null}
        {props.pinned ? null : props.full && !props.closeTo ? (
          <Button label="Share to a channel" variant="ghost" size="sm" />
        ) : (
          <IconButton
            label="Close"
            variant="ghost"
            size="sm"
            icon={<XIcon className="size-4" />}
            onClick={go(props.closeTo ?? "channel")}
          />
        )}
      </header>
      <div className="feed">{props.children}</div>
      {props.session ? (
        <div className="session">
          <Face who="do" size={20} />
          {props.session.state}
          <span className="flex-1" />
          <span className="text-(--faint)">{props.session.model}</span>
          <span className="text-(--faint)">{props.session.payer}</span>
          {props.session.stop ? <Button label="Stop" size="sm" variant="ghost" /> : null}
        </div>
      ) : null}
      <div className="dock">
        <Composer placeholder={props.placeholder ?? "Reply"} />
      </div>
    </section>
  )
}

function TalkThread() {
  return (
    <Thread place="# storefront">
      <Message small who="grace" time="10:02">
        <p>
          The checkout test flaked on Safari again. Third time this week, and it blocked the 2.4
          release branch.
        </p>
        <Reactions items={[["😩", 2, true]]} />
      </Message>
      <div className="day">3 replies</div>
      <Message small who="lin" time="10:05">
        <p>It only fails on WebKit for me, never Chromium.</p>
      </Message>
      <Message small who="grace" time="10:06">
        <p>Same here. I think it’s the payment iframe, it mounts late on Safari.</p>
        <Reactions items={[["👍", 1]]} />
      </Message>
      <Message small who="lin" time="10:09">
        <p>Could be. Ada already asked Agent to look, see her message below.</p>
      </Message>
    </Thread>
  )
}

/** Beside the inbox a session is the page's main column, under its own title. */
const fromInbox = (title: string) => ({ full: true, title, pinned: true })

function SessionThread({ inbox = false }: { inbox?: boolean }) {
  return (
    <Thread
      {...(inbox ? fromInbox("Fix the Safari checkout flake") : {})}
      place="# storefront"
      session={{
        state: <span className="shimmer">Editing e2e/helpers/pay.ts</span>,
        model: "Opus 5.5 high",
        payer: "Ada’s sign-in",
        diff: [18, 6],
        stop: true,
      }}
    >
      <Message small who="ada" time="10:04">
        <p>
          <At>Agent</At> can you find out why <Code>checkout.spec.ts</Code> flakes on Safari? Don’t
          touch the retry config.
        </p>
      </Message>
      <div className="day">6 replies</div>
      <Message small who="do" time="10:06">
        <Work>Read 14 files, ran 3 commands</Work>
        <p>
          3 of 20 runs fail on WebKit: the click on Pay is intercepted by <Code>.pay-skeleton</Code>
          .
        </p>
      </Message>
      <Message small who="grace" time="10:07">
        <p>Check Firefox too while it’s running, it failed there once last month.</p>
      </Message>
      <Message small who="do" time="10:11">
        <Work>Edited 3 files, ran 6 commands</Work>
        <p>
          Found it. The test clicked <b>Pay</b> before the payment frame had mounted. It now waits
          for the frame’s <Code>ready</Code> event. 40 runs each on Safari and Firefox, 0 failures.
        </p>
        <PullRequest
          number={482}
          title="Wait for the payment frame before clicking Pay"
          added={18}
          removed={6}
        />
        <Reactions
          items={[
            ["🎉", 3, true],
            ["👀", 1],
          ]}
        />
      </Message>
      <Message small who="lin" time="10:12">
        <p>Told you it was the iframe.</p>
      </Message>
      <Message small who="you" time="10:14">
        <p>
          Can <Code>waitForPayFrame</Code> take a timeout so slow CI doesn’t hang?
        </p>
      </Message>
    </Thread>
  )
}

function PausedThread({ inbox = false }: { inbox?: boolean }) {
  return (
    <Thread
      {...(inbox ? fromInbox("Bump Playwright to 1.60") : {})}
      place="# storefront"
      session={{
        state: <span>Paused</span>,
        model: "GPT-6 high",
        payer: "Lin’s sign-in",
        diff: [4, 4],
      }}
    >
      <Message small who="lin" time="10:15">
        <p>
          <At>Agent</At> bump Playwright to 1.60 in this repo. Separate PR please.
        </p>
      </Message>
      <div className="day">2 replies</div>
      <Message small who="do" time="10:17">
        <Work>Edited package.json, ran 2 commands</Work>
        <p>Bumped to 1.60 and reinstalled the browsers. Running the suite now.</p>
      </Message>
      <div className="notice">
        <p className="font-medium">Lin’s ChatGPT sign-in reached its limit</p>
        <p className="text-muted-foreground">
          It resets at 3:00 PM. Anyone in #storefront can carry this on with their own sign-in. The
          branch and the sandbox stay as they are.
        </p>
        <div className="mt-3 flex items-center gap-2">
          <Button label="Continue on mine" variant="primary" size="sm" />
          <Button
            label="Opus 5.5 high"
            variant="ghost"
            size="sm"
            endContent={<ChevronDownIcon className="size-3.5" />}
          />
        </div>
      </div>
    </Thread>
  )
}

function SoloSession({ inbox = false }: { inbox?: boolean }) {
  return (
    <Thread
      full
      title="Cache pricing lookups"
      place="Only you"
      placeholder="Reply"
      session={{
        state: <span className="shimmer">Running pnpm test</span>,
        model: "Opus 5.5 high",
        payer: "Your sign-in",
        diff: [42, 9],
        stop: true,
      }}
    >
      <Message who="you" time="10:01">
        <p>
          Price lookups hit the API on every render. Add an LRU cache in front of{" "}
          <Code>fetchPrice</Code>, five minute TTL.
        </p>
      </Message>
      <Message who="do" time="10:05">
        <Work>Edited lru.mjs, client.mjs and 1 more, ran 4 commands</Work>
        <p>
          Done. <Code>fetchPrice</Code> reads through an LRU of 1,000 entries with a five minute
          TTL, and rows that ask for the same SKU at once share one request. Cold start goes from
          312 requests to 204, and a re-render from 312 to 0. All 3 tests pass.
        </p>
      </Message>
      <Message who="you" time="10:09">
        <p>Nice. Can the TTL be set per call? Some prices change every minute.</p>
      </Message>
    </Thread>
  )
}

/* ---------- the inbox: every session you are in, wherever it lives ---------- */

/** Drawn as Do Code's sidebar is today: a title and what it waits on, then where it lives. */
function Inbox({ view }: { view: View }) {
  const open: View = view === "inbox" ? "inbox-paused" : view === "solo" ? "inbox-solo" : view
  const row = (o: {
    title: string
    where: string
    status: "needs" | "working" | "unread" | "read"
    when?: string
    to?: View
  }) => (
    <button
      key={o.title}
      type="button"
      className="thread-row"
      data-on={o.to !== undefined && o.to === open ? "" : undefined}
      data-status={o.status}
      onClick={o.to ? go(o.to) : undefined}
    >
      <span className="thread-row-top">
        <span className="thread-row-title">{o.title}</span>
        <span className="thread-row-status">
          {o.status === "needs" ? (
            "Needs you"
          ) : o.status === "working" ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" />
          ) : (
            o.when
          )}
        </span>
      </span>
      <span className="thread-row-where">{o.where}</span>
    </button>
  )
  return (
    <aside className="sidebar">
      <div className="side-top">
        <span className="team">Inbox</span>
        <IconButton
          label="New session"
          variant="ghost"
          size="sm"
          icon={<SquarePenIcon className="size-4" />}
        />
      </div>
      {row({
        title: "Bump Playwright to 1.60",
        where: "# storefront",
        status: "needs",
        to: "inbox-paused",
      })}
      {row({ title: "Migrate settings to the new form", where: "Solo", status: "needs" })}
      {row({
        title: "Fix the Safari checkout flake",
        where: "# storefront",
        status: "working",
        to: "inbox-session",
      })}
      {row({ title: "Cache pricing lookups", where: "Solo", status: "working", to: "inbox-solo" })}
      {row({
        title: "Rate-limit the public API",
        where: "# api-gateway",
        status: "unread",
        when: "1h",
      })}
      {row({ title: "Release notes for 2.4", where: "Solo", status: "read", when: "1h" })}
      {row({
        title: "What merged into release/2.4",
        where: "Ada Lovelace",
        status: "read",
        when: "2h",
      })}
      <span className="flex-1" />
      <button type="button" className="settled">
        Settled <span>12</span>
        <ChevronDownIcon className="ml-auto size-3.5 -rotate-90" />
      </button>
    </aside>
  )
}

/* ---------- the page ---------- */

function useView(): View {
  const read = (): View => {
    const hash = location.hash.slice(1) as View
    return VIEWS.some(([view]) => view === hash) || hash.startsWith("inbox-") || hash === "solo"
      ? hash
      : "inbox"
  }
  const [view, setView] = useState<View>(read)
  useEffect(() => {
    const change = () => setView(read())
    addEventListener("hashchange", change)
    return () => removeEventListener("hashchange", change)
  }, [])
  return view
}

function App() {
  const view = useView()
  const query = new URLSearchParams(location.search)
  const dark = query.has("dark")
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark)
    document.documentElement.style.setProperty("color-scheme", dark ? "dark" : "light")
  }, [dark])
  useEffect(() => {
    for (const feed of document.querySelectorAll(".feed:not(.inbox)"))
      feed.scrollTop = feed.scrollHeight
  }, [view])
  const open = view === "talk" || view === "session" || view === "paused" ? view : null
  return (
    <Theme theme={neutralTheme} mode={dark ? "dark" : "light"}>
      <div className="shell">
        <Rail view={view} />
        <Sidebar view={view} />
        <main className="flex min-h-0 min-w-0 gap-2">
          {inInbox(view) ? null : view === "dm" ? <DirectMessage /> : <Channel open={open} />}
          {view === "talk" ? (
            <TalkThread />
          ) : view === "session" ? (
            <SessionThread />
          ) : view === "paused" ? (
            <PausedThread />
          ) : null}
          {view === "inbox-session" ? (
            <SessionThread inbox />
          ) : view === "inbox-paused" || view === "inbox" ? (
            <PausedThread inbox />
          ) : view === "inbox-solo" || view === "solo" ? (
            <SoloSession inbox />
          ) : null}
        </main>
      </div>
      {query.has("shot") ? null : (
        <div className="screens">
          {VIEWS.map(([key, label]) => (
            <a key={key} href={`#${key}`} data-on={key === view ? "" : undefined}>
              {label}
            </a>
          ))}
          <a href={dark ? location.pathname + location.hash : `?dark${location.hash}`}>
            {dark ? "Light" : "Dark"}
          </a>
        </div>
      )}
    </Theme>
  )
}

createRoot(document.getElementById("root")!).render(<App />)
