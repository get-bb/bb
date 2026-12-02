/**
 * do-code: a message in a place or a thread (docs/proposals/channels.md, section 4): a face, the
 * name, the time and the words, drawn as the app draws a person's message (ChatMarkdown) with
 * mentions heavier; under it its reactions and the line that opens its thread. While hovered, a
 * quiet row of controls: react, reply in the thread, and for one's own, edit and delete.
 */
import type {
  AuthorId,
  ChannelMessage as Message,
  ChannelSession,
  Mentionable,
} from "@do-code/protocol";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import type { Root, RootContent } from "mdast";
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";

import { BotIcon, MessageSquareIcon, MoreHorizontalIcon, SmilePlusIcon } from "~/lib/icons";
import { scopeThreadRef } from "~/model/environment";
import type { ThreadId } from "@do-code/shared/types";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { modelVendor } from "../../modelVendors";
import { useQuietThreadShell } from "../../state/entities";
import { ModelIcon } from "../chat/ModelIcon";
import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { useShownPicture } from "../docode/people/marks";
import { ChannelMessageImages } from "./ChannelAttachments";
import {
  authorFrom,
  COMMON_EMOJI,
  initialsOf,
  mentionPieces,
  reactionChips,
  replyLineOf,
  tintOf,
  type Author,
} from "./channels.logic";

/** What a message needs from around it: who is reading, the team's people, what can be done. */
export type MessageContext = {
  readonly me: string;
  readonly people: readonly Mentionable[];
  readonly nameOf: (userId: string) => string;
  readonly react: (message: Message, emoji: string, on: boolean) => void;
  readonly edit: (message: Message, text: string) => Promise<unknown>;
  readonly remove: (message: Message) => void;
  /** Open the message's thread; absent in the thread itself. */
  readonly openThread?: ((message: Message) => void) | undefined;
  /** The thread open beside the place, if any. */
  readonly openRootId?: string | undefined;
  /** The freshest word of the session on a message's thread (the store's `sessions`). */
  readonly sessionOf?: ((message: Message) => ChannelSession | null) | undefined;
};

/* ---------- faces ---------- */

export function Face({ author, size = 36 }: { author: Author; size?: number | undefined }) {
  const style = { width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.36)) };
  if (author.kind === "agent") return <AgentFace sessionId={author.id} size={size} />;
  return <PersonPicture author={author} style={style} />;
}

/** A person's picture, or their initials on their tint. */
function PersonPicture({ author, style }: { author: Author; style: CSSProperties }) {
  const picture = useShownPicture(author.id);
  return (
    <span
      className="ch-face"
      data-tint={tintOf(author.id, 6)}
      data-picture={picture.src !== null ? "" : undefined}
      style={style}
      aria-hidden
    >
      {picture.src !== null ? (
        <img src={picture.src} alt="" onError={picture.onError} />
      ) : (
        initialsOf(author.name)
      )}
    </span>
  );
}

/**
 * The agent's face: the glyph of the maker of the model its session runs (the session's thread
 * shell says which), or a bot where that is not known.
 */
function AgentFace(props: { sessionId: string; size: number }) {
  const ref = useMemo(() => scopeThreadRef(props.sessionId as ThreadId), [props.sessionId]);
  const model = useQuietThreadShell(ref)?.model.model;
  const { size } = props;
  const glyph = { width: size * 0.56, height: size * 0.56 };
  const known = (modelVendor(model)?.maker ?? null) !== null;
  return (
    <span
      className="ch-face"
      data-agent={known ? "model" : ""}
      data-channels-agent-model={model}
      style={{ width: size, height: size }}
      aria-hidden
    >
      {known ? (
        <ModelIcon model={model} fallbackName="Agent" className="size-full" />
      ) : (
        <BotIcon style={glyph} />
      )}
    </span>
  );
}

/** A person's face by their user id. */
export function PersonFace(props: { userId: string; name: string; size?: number }) {
  return <Face author={{ kind: "person", id: props.userId, name: props.name }} size={props.size} />;
}

/* ---------- words ---------- */

/** A remark plugin: each `@name` that names someone of the team (or `@Agent`) is drawn heavier. */
function remarkMentions(people: readonly Mentionable[]) {
  const visit = (node: { children?: RootContent[] }) => {
    if (node.children === undefined) return;
    const next: RootContent[] = [];
    for (const child of node.children) {
      if (child.type === "text") {
        for (const piece of mentionPieces(child.value, people)) {
          next.push(
            piece.mention
              ? ({
                  type: "strong",
                  data: { hProperties: { dataMention: "" } },
                  children: [{ type: "text", value: piece.text }],
                } as RootContent)
              : { type: "text", value: piece.text },
          );
        }
        continue;
      }
      if (child.type !== "link" && "children" in child) visit(child as { children: RootContent[] });
      next.push(child);
    }
    node.children = next;
  };
  return (tree: Root) => visit(tree);
}

export const ChannelText = memo(function ChannelText(props: {
  text: string;
  people: readonly Mentionable[];
}) {
  const plugins = useMemo(
    () =>
      [[remarkMentions, props.people]] as NonNullable<
        Parameters<typeof ChatMarkdown>[0]["extraRemarkPlugins"]
      >,
    [props.people],
  );
  return (
    <ChatMarkdown
      text={props.text}
      cwd={undefined}
      className="text-[15px] leading-normal"
      lineBreaks
      parseRawHtml={false}
      extraRemarkPlugins={plugins}
    />
  );
});

/* ---------- time ---------- */

export function useTimeOf(): (at: number) => string {
  const format = useClientSettings((settings) => settings.timestampFormat);
  return (at) => formatShortTimestamp(new Date(at).toISOString(), format);
}

/** Now, moved on each minute, for "Today" and "Last reply ...". */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/* ---------- reactions ---------- */

/** The few common emoji to pick from, by a message's control or its reactions' `+`. */
export function EmojiPicker(props: {
  onPick: (emoji: string) => void;
  onClose: () => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector("button")?.focus();
    const away = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) props.onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onClose();
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key);
    };
  });
  return (
    <div
      ref={ref}
      className={`ch-picker ${props.className ?? ""}`}
      style={props.style}
      role="menu"
      aria-label="Add a reaction"
      data-channels-picker=""
    >
      {COMMON_EMOJI.map((emoji) => (
        <button
          key={emoji}
          type="button"
          role="menuitem"
          className="ch-emoji"
          aria-label={`React with ${emoji}`}
          onClick={() => {
            props.onPick(emoji);
            props.onClose();
          }}
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

function Reactions({ message, context }: { message: Message; context: MessageContext }) {
  const chips = reactionChips(message.reactions, context.me);
  if (chips.length === 0) return null;
  return (
    <div className="ch-reactions" data-channels-reactions="">
      {chips.map((chip) => (
        <button
          key={chip.emoji}
          type="button"
          className="ch-reaction"
          data-mine={chip.mine ? "" : undefined}
          data-channels-reaction={chip.emoji}
          aria-pressed={chip.mine}
          aria-label={`${chip.emoji} ${chip.count}`}
          onClick={() => context.react(message, chip.emoji, !chip.mine)}
        >
          <span className="ch-emoji">{chip.emoji}</span>
          {chip.count}
        </button>
      ))}
    </div>
  );
}

/* ---------- the reply line ---------- */

function ReplyLine({ message, context }: { message: Message; context: MessageContext }) {
  const now = useNow();
  const timeOf = useTimeOf();
  const line = replyLineOf(message, now, timeOf, context.sessionOf?.(message) ?? message.session);
  if (line === null || context.openThread === undefined) return null;
  const open = context.openRootId === message.id;
  return (
    <button
      type="button"
      className="ch-replies"
      data-open={open ? "" : undefined}
      data-channels-replies={message.replyCount}
      data-channels-session={message.session === null ? undefined : line.tone}
      onClick={() => context.openThread?.(message)}
    >
      <span className="ch-replies-faces">
        {line.faces.map((author: AuthorId) => (
          <Face key={author} author={authorFrom(author, context.nameOf)} size={20} />
        ))}
      </span>
      {line.count === "" ? null : <span className="ch-replies-count">{line.count}</span>}
      {/* A session's status, in place of when the last reply was. */}
      {line.state === "" ? null : (
        <span className="ch-replies-state" data-tone={line.tone}>
          {line.state}
        </span>
      )}
    </button>
  );
}

/* ---------- editing ---------- */

function EditBox(props: { text: string; save: (text: string) => void; cancel: () => void }) {
  const [text, setText] = useState(props.text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const coarse = useMediaQuery({ pointer: "coarse" });
  useEffect(() => {
    const box = ref.current;
    if (box === null) return;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);
  useEffect(() => {
    const box = ref.current;
    if (box === null) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [text]);
  return (
    <div className="ch-edit">
      <div className="ch-composer">
        <textarea
          ref={ref}
          rows={1}
          aria-label="Edit message"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              props.cancel();
            } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (text.trim() === "") return;
              props.save(text.trim());
            }
          }}
        />
      </div>
      {/* A phone's keyboard has no Escape: there, the two as buttons. */}
      {coarse ? (
        <div className="ch-edit-actions">
          <Button label="Cancel" size="sm" variant="ghost" onClick={props.cancel} />
          <Button
            label="Save"
            size="sm"
            variant="primary"
            isDisabled={text.trim() === ""}
            onClick={() => props.save(text.trim())}
          />
        </div>
      ) : (
        <div className="ch-edit-hint">Enter to save, Escape to cancel</div>
      )}
    </div>
  );
}

/* ---------- the message last touched ---------- */

// On a touch screen a message's controls show on the message last touched, as a session's
// messages show theirs, until another, or nothing, is touched. Kept here rather than left to
// :hover, which a touch leaves on whatever is under the finger after the page changes.
let touched: string | null = null;
const touchedListeners = new Set<() => void>();
const onTouch = (event: PointerEvent) => {
  if (event.pointerType !== "touch") return;
  const target = event.target instanceof Element ? event.target : null;
  // A touch on something of the message's that does a thing of its own (its reply line, a
  // reaction, a link) is that thing's; its controls and its picker keep it.
  const control = target?.closest("button, a, textarea, input");
  const own = control != null && control.closest(".ch-actions, .ch-picker") === null;
  const message = own ? null : target?.closest("[data-channels-message]");
  const next = message?.getAttribute("data-channels-message") ?? null;
  if (next === touched) return;
  touched = next;
  for (const listener of [...touchedListeners]) listener();
};
const subscribeTouched = (listener: () => void) => {
  if (touchedListeners.size === 0) document.addEventListener("pointerdown", onTouch, true);
  touchedListeners.add(listener);
  return () => {
    touchedListeners.delete(listener);
    if (touchedListeners.size === 0) document.removeEventListener("pointerdown", onTouch, true);
  };
};
const useTouched = (id: string) =>
  useSyncExternalStore(
    subscribeTouched,
    () => touched === id,
    () => false,
  );

/* ---------- the message ---------- */

export const ChannelMessage = memo(function ChannelMessage(props: {
  message: Message;
  context: MessageContext;
  continued?: boolean;
  pending?: boolean;
  /** In a thread: a little smaller, and no reply line. */
  small?: boolean;
  /** Above its words: the agent's work before it spoke, folded (ChannelSession.tsx). */
  lead?: ReactNode;
  children?: ReactNode;
}) {
  const { message, context } = props;
  const author = authorFrom(message.author, context.nameOf);
  const timeOf = useTimeOf();
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const mine = message.author === `person:${context.me}`;
  const deleted = message.deletedAt !== null;
  const continued = props.continued === true && !editing;
  const time = timeOf(message.createdAt);
  const coarse = useMediaQuery({ pointer: "coarse" });
  const size = coarse ? "md" : "sm";
  const isTouched = useTouched(message.id);
  return (
    <article
      className="ch-message"
      data-continued={continued ? "" : undefined}
      data-pending={props.pending ? "" : undefined}
      data-small={props.small ? "" : undefined}
      data-menu={picking || menu ? "" : undefined}
      data-picking={picking ? "" : undefined}
      data-touched={isTouched ? "" : undefined}
      data-channels-message={message.id}
      data-channels-author={author.name}
    >
      <div className="ch-gutter">
        {continued ? (
          <time dateTime={new Date(message.createdAt).toISOString()}>{time}</time>
        ) : (
          <Face author={author} size={props.small ? 32 : 36} />
        )}
      </div>
      <div className="ch-main">
        {continued ? null : (
          <header className="ch-message-head">
            <span className="ch-name">{author.name}</span>
            <time dateTime={new Date(message.createdAt).toISOString()}>{time}</time>
            {message.editedAt !== null && !deleted ? (
              <span className="ch-edited">edited</span>
            ) : null}
          </header>
        )}
        {deleted ? null : props.lead}
        {deleted ? (
          <div className="ch-body ch-deleted">This message was deleted.</div>
        ) : editing ? (
          <EditBox
            text={message.text}
            cancel={() => setEditing(false)}
            save={(text) => {
              setEditing(false);
              if (text !== message.text) void context.edit(message, text);
            }}
          />
        ) : (
          <>
            {message.text === "" ? null : (
              <div className="ch-body" data-channels-text="">
                <ChannelText text={message.text} people={context.people} />
              </div>
            )}
            {message.images === undefined || message.images.length === 0 ? null : (
              <ChannelMessageImages messageId={message.id} images={message.images} />
            )}
          </>
        )}
        {deleted ? null : <Reactions message={message} context={context} />}
        {props.small ? null : <ReplyLine message={message} context={context} />}
        {props.children}
      </div>
      {deleted || props.pending || editing ? null : (
        // On a touch screen they show on the message last touched (`useTouched`), a size up
        // for a finger.
        <div className="ch-actions">
          <IconButton
            label="Add a reaction"
            tooltip="Add a reaction"
            variant="ghost"
            size={size}
            icon={<SmilePlusIcon className="size-4" />}
            onClick={() => setPicking((open) => !open)}
          />
          {context.openThread === undefined ? null : (
            <IconButton
              label="Reply in thread"
              tooltip="Reply in thread"
              variant="ghost"
              size={size}
              icon={<MessageSquareIcon className="size-4" />}
              onClick={() => context.openThread?.(message)}
            />
          )}
          {mine ? (
            <DropdownMenu
              presentation="adaptive"
              isMenuOpen={menu}
              onOpenChange={setMenu}
              alignment="end"
              menuWidth={160}
              renderTrigger={(trigger) => (
                <IconButton
                  {...trigger}
                  label="More"
                  tooltip="More"
                  variant="ghost"
                  size={size}
                  icon={<MoreHorizontalIcon className="size-4" />}
                />
              )}
              items={[
                { label: "Edit", onClick: () => setEditing(true) },
                { label: "Delete", onClick: () => context.remove(message) },
              ]}
            />
          ) : null}
        </div>
      )}
      {picking ? (
        <EmojiPicker
          // Under a finger, in the controls' stead rather than over the words under them.
          style={coarse ? { top: -14, right: 8 } : { top: 18, right: 8 }}
          onClose={() => setPicking(false)}
          onPick={(emoji) => {
            const had = message.reactions.some(
              (reaction) =>
                reaction.emoji === emoji && reaction.by.includes(`person:${context.me}`),
            );
            if (!had) context.react(message, emoji, true);
          }}
        />
      ) : null}
    </article>
  );
});
