/**
 * do-code: the box a person writes in, in a place or a thread: plain text over lines, Enter
 * sends, Shift+Enter breaks the line, and `@` offers the agent, then the place's people, to
 * mention. Pictures are attached as a thread's composer attaches them: "+", pasted or dropped
 * (ChannelAttachments.tsx). The model and effort are the thread composer's own controls
 * (`SessionModelControls`): in a thread that has a session they are the session's, and once the
 * words mention `@Agent` where no session is yet, they are what it will start on, and go with the
 * post (`SessionChoice`). Its own small box, not the session composer, whose editor is for a
 * session.
 */
import type { ChannelAttachment, SessionChoice } from "@do-code/client/channels";
import { IconButton } from "@astryxdesign/core/IconButton";
import { handleOf, mentionsAgent, type Mentionable, type ThinkingLevel } from "@do-code/protocol";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useIsMobile } from "~/hooks/useMediaQuery";
import { CornerDownLeftIcon, PlusIcon } from "~/lib/icons";
import { defaultThinkingOf, resolveModel } from "../../models";
import { modelCatalogAtom } from "../../state/appSettings";
import { insertMention, matchPeople, mentionAt } from "./channels.logic";
import { Face, PersonFace } from "./ChannelMessage";
import { ChannelAttachmentStrip, useChannelAttachments } from "./ChannelAttachments";
import { SessionModelControls, type SessionModel } from "./ChannelSession";
import { AGENT_MENTIONABLE, withAgent } from "./session.logic";

/** What was being written in each place and thread, for this tab, kept while it is open. */
const drafts = new Map<string, string>();

export function ChannelComposer(props: {
  /** Where the draft is kept: a place's id, or a thread's. */
  draftKey: string;
  placeholder: string;
  people: readonly Mentionable[];
  send: (
    text: string,
    choice: SessionChoice | undefined,
    attachments: readonly ChannelAttachment[],
  ) => Promise<unknown>;
  autoFocus?: boolean;
  /** No session is on the thread yet: a mention of `@Agent` starts one, on the shown choice. */
  starts?: boolean;
  /** The thread's session: its model and effort, which the box shows and changes. */
  session?: SessionModel;
}) {
  const [text, setText] = useState(() => drafts.get(props.draftKey) ?? "");
  const [caret, setCaret] = useState(0);
  const [chosen, setChosen] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  /** Where the caret goes once the text a mention was put into is drawn. */
  const caretAfter = useRef<number | null>(null);
  const catalog = useAtomValue(modelCatalogAtom);
  const [picked, setPicked] = useState<{ model: string; thinking: ThinkingLevel | undefined }>();
  const model = picked?.model ?? resolveModel(catalog, catalog?.defaultModel) ?? "";
  const thinking = picked === undefined ? defaultThinkingOf(catalog, model) : picked.thinking;
  const starting = props.starts === true && model !== "" && mentionsAgent(text);
  const attachments = useChannelAttachments();
  const fileInput = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const canSend = (text.trim() !== "" || attachments.images.length > 0) && !sending;

  // A phone's keyboard comes up only when the person asks for it, as for a session's composer.
  const phone = useIsMobile();
  useEffect(() => {
    setText(drafts.get(props.draftKey) ?? "");
    if (props.autoFocus !== false && !phone) ref.current?.focus();
  }, [props.draftKey, props.autoFocus, phone]);
  useEffect(() => {
    if (text === "") drafts.delete(props.draftKey);
    else drafts.set(props.draftKey, text);
  }, [text, props.draftKey]);
  useLayoutEffect(() => {
    const box = ref.current;
    if (box === null) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
    // Before anything more is typed: what is typed next goes after the mention.
    const caret = caretAfter.current;
    if (caret !== null) {
      caretAfter.current = null;
      box.focus();
      box.setSelectionRange(caret, caret);
    }
  }, [text]);

  const at = mentionAt(text, caret);
  const offered =
    at === null || at.start === dismissed
      ? []
      : withAgent(at.query, matchPeople(at.query, props.people));
  const open = offered.length > 0;
  const choice = Math.min(chosen, Math.max(0, offered.length - 1));

  const mention = (person: Mentionable) => {
    if (at === null) return;
    const next = insertMention(text, at, person);
    caretAfter.current = next.caret;
    setText(next.text);
    setCaret(next.caret);
    setChosen(0);
  };

  const submit = () => {
    const said = text.trim();
    if (!canSend) return;
    const pictures = attachments.images;
    const choice = starting
      ? { model, ...(thinking === undefined ? {} : { thinking }) }
      : undefined;
    setText("");
    setCaret(0);
    setSending(pictures.length > 0);
    void (async () => {
      // The pictures go once each is uploaded; the words wait with them.
      const taken = await attachments.take().catch((error: unknown) => {
        attachments.setError(error instanceof Error ? error.message : String(error));
        return null;
      });
      if (taken === null) {
        setText((now) => (now === "" ? said : now));
        return;
      }
      try {
        await props.send(said, choice, taken.attachments);
        taken.done();
      } catch {
        // Not taken: the words and the pictures come back to the box, to try again.
        setText((now) => (now === "" ? said : now));
        attachments.restore(pictures);
      }
    })().finally(() => setSending(false));
  };

  return (
    <div
      className="ch-dock"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        const files = Array.from(event.dataTransfer.files);
        if (files.length === 0) return;
        event.preventDefault();
        void attachments.add(files).then(() => ref.current?.focus());
      }}
    >
      {open ? (
        <div
          className="ch-mentions"
          role="listbox"
          aria-label="Who to mention"
          data-channels-mentions=""
        >
          {offered.map((person, index) => (
            <button
              key={person.id}
              type="button"
              role="option"
              aria-selected={index === choice}
              data-on={index === choice ? "" : undefined}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => mention(person)}
              onPointerEnter={() => setChosen(index)}
            >
              {person === AGENT_MENTIONABLE ? (
                <Face author={{ kind: "agent", id: "agent", name: "Agent" }} size={22} />
              ) : (
                <PersonFace userId={person.id} name={person.name} size={22} />
              )}
              <span>{person.name}</span>
              {person === AGENT_MENTIONABLE ? null : (
                <span className="ch-handle">@{handleOf(person)}</span>
              )}
            </button>
          ))}
        </div>
      ) : null}
      <div
        className="ch-composer"
        data-starting={starting ? "" : undefined}
        data-channels-composer=""
      >
        <ChannelAttachmentStrip attachments={attachments} />
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder={props.placeholder}
          aria-label={props.placeholder}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setChosen(0);
            if (dismissed !== null && event.target.value.slice(dismissed, dismissed + 1) !== "@")
              setDismissed(null);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length === 0) return;
            event.preventDefault();
            void attachments.add(files);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (open) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setChosen((choice + step + offered.length) % offered.length);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                mention(offered[choice]!);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setDismissed(at?.start ?? null);
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="ch-composer-foot">
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              void attachments.add(files).then(() => ref.current?.focus());
            }}
          />
          <IconButton
            label="Attach pictures"
            tooltip="Attach pictures"
            size="sm"
            variant="ghost"
            icon={<PlusIcon className="size-4" />}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => fileInput.current?.click()}
          />
          {starting ? (
            <SessionModelControls
              catalog={catalog}
              model={model}
              thinking={thinking}
              onChange={(next, level) => {
                setPicked({ model: next, thinking: level ?? defaultThinkingOf(catalog, next) });
                ref.current?.focus();
              }}
            />
          ) : props.session !== undefined ? (
            <SessionModelControls
              catalog={props.session.catalog}
              model={props.session.model}
              thinking={props.session.thinking}
              disabled={props.session.disabled}
              onChange={props.session.onChange}
            />
          ) : null}
          <span className="flex-1" />
          <IconButton
            label="Send"
            tooltip="Send"
            size="sm"
            variant={canSend ? "primary" : "ghost"}
            icon={<CornerDownLeftIcon className="size-4" />}
            isDisabled={!canSend}
            onClick={submit}
          />
        </div>
      </div>
    </div>
  );
}
