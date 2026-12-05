import type { PromptMentionResource, PromptTextMention } from "@bb/domain";
import { useStoryMessageActions } from "@/components/thread/timeline/story-message-actions";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import type { TimelineConversationTurnRequest } from "@bb/server-contract";
import type { ReactNode } from "react";
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";
import {
  StoryDraftPromptBox,
  useStoryPromptDraft,
} from "@/components/thread/timeline/StoryDraftPromptBox";
import { StoryCard, StoryRow } from "../../../../.ladle/story-card";

export default {
  title: "thread/timeline/User Message Markdown",
};

function TimelineStage({
  children,
  revealMessageActions = false,
}: {
  children: ReactNode;
  revealMessageActions?: boolean;
}) {
  return (
    <div
      className={`w-full max-w-[760px] ${
        revealMessageActions ? "[&_button]:opacity-100" : ""
      }`}
    >
      {children}
    </div>
  );
}

const resolveMentionLink = () => () => {};

const acceptedMessage: TimelineConversationTurnRequest = {
  isGrouped: false,
  kind: "message",
  status: "accepted",
};

function mentionAt(
  text: string,
  token: string,
  resource: PromptMentionResource,
): PromptTextMention {
  const start = text.indexOf(token);
  return { start, end: start + token.length, resource };
}

function UserMessage({
  text,
  mentions = [],
  composerHost,
  revealMessageActions = false,
}: {
  text: string;
  mentions?: readonly PromptTextMention[];
  composerHost?: PluginComposerHost;
  revealMessageActions?: boolean;
}) {
  const actions = useStoryMessageActions({
    role: "user",
    text,
    ...(composerHost === undefined ? {} : { composerHost }),
  });
  return (
    <TimelineStage revealMessageActions={revealMessageActions}>
      <ConversationMessageContent
        role="user"
        compact={false}
        originPluginId={null}
        initiator="user"
        senderThreadId={null}
        senderThreadTitle={null}
        senderIsPluginSideChat={false}
        resolveMentionLink={resolveMentionLink}
        actions={actions}
        systemMessageKind="unlabeled"
        systemMessageSubject={null}
        text={text}
        timestamp={0}
        attachments={null}
        mentions={mentions}
        projectId="proj_demo"
        turnRequest={acceptedMessage}
      />
    </TimelineStage>
  );
}

const FORMATTING_BODY = [
  "# Plan for the markdown work",
  "",
  "Render user bubbles as **markdown** with _emphasis_ and `inline code`.",
  "",
  "## Steps",
  "",
  "1. Generalize the mention pipeline",
  "2. Wire the `promptMentions` prop",
  "3. Render the bubble",
  "",
  "- keep the char cap",
  "- keep collapse / expand",
].join("\n");

const MENTIONS_BODY =
  "Ask @thread:thr_child to update @src/promptbox/PromptBoxInternal.tsx, then run /deploy.";
const MENTIONS: readonly PromptTextMention[] = [
  mentionAt(MENTIONS_BODY, "@thread:thr_child", {
    kind: "thread",
    threadId: "thr_child",
    projectId: "proj_demo",
    label: "Prompt markdown",
  }),
  mentionAt(MENTIONS_BODY, "@src/promptbox/PromptBoxInternal.tsx", {
    kind: "path",
    source: "workspace",
    entryKind: "file",
    path: "src/promptbox/PromptBoxInternal.tsx",
    label: "PromptBoxInternal.tsx",
  }),
  mentionAt(MENTIONS_BODY, "/deploy", {
    kind: "command",
    trigger: "/",
    name: "deploy",
    source: "command",
    origin: "user",
    label: "deploy",
    argumentHint: null,
  }),
];

const QUOTE_BODY = [
  "> First we backfill the new column at the server boundary,",
  "> then flip reads once every row is populated.",
  "",
  "Which phase is safe to deploy on a Friday?",
].join("\n");

const LONG_BODY = [
  "# Migration rollout",
  "",
  ...Array.from(
    { length: 20 },
    (_unused, index) =>
      `${index + 1}. Step ${index + 1}: verify the batch, then advance the cursor and re-check invariants.`,
  ),
].join("\n");

export function Overview() {
  const promptDraft = useStoryPromptDraft();

  return (
    <StoryCard>
      <StoryRow
        label="formatting (hover)"
        hint="production behavior — hover or focus the message to reveal actions"
      >
        <UserMessage
          text={FORMATTING_BODY}
          composerHost={promptDraft.composerHost}
        />
      </StoryRow>
      <StoryRow
        label="mentions"
        hint="thread (linked), file (interactive), and slash-command pills inside markdown"
      >
        <UserMessage
          text={MENTIONS_BODY}
          mentions={MENTIONS}
          composerHost={promptDraft.composerHost}
          revealMessageActions
        />
      </StoryRow>
      <StoryRow
        label="blockquote"
        hint="`> ` lines render as a native markdown blockquote + reply paragraph"
      >
        <UserMessage
          text={QUOTE_BODY}
          composerHost={promptDraft.composerHost}
          revealMessageActions
        />
      </StoryRow>
      <StoryRow
        label="long (collapsible)"
        hint="clamped to ~15 lines with a Show more / Show less toggle"
      >
        <UserMessage
          text={LONG_BODY}
          composerHost={promptDraft.composerHost}
          revealMessageActions
        />
      </StoryRow>
      <StoryRow
        label="add to chat result"
        hint="click Add to chat under any markdown user message, then type below the quote"
      >
        <StoryDraftPromptBox draft={promptDraft} />
      </StoryRow>
    </StoryCard>
  );
}

const MARKER_WIDTH_CASES = [
  {
    label: "1–9",
    text: Array.from(
      { length: 9 },
      (_, index) => `${index + 1}. Item ${index + 1}`,
    ).join("\n"),
  },
  { label: "10–12", text: "10. Item ten\n11. Item eleven\n12. Item twelve" },
  {
    label: "98–101",
    text: "98. Item ninety-eight\n99. Item ninety-nine\n100. Item one hundred\n101. Item one hundred one",
  },
  {
    label: "Nested 7–11",
    text: "1. Outer item\n\n   7. Nested seven\n   8. Nested eight\n   9. Nested nine\n   10. Nested ten\n   11. Nested eleven\n\n2. Another outer item",
  },
];

export function OrderedListMarkers() {
  return (
    <StoryCard>
      {(["user", "assistant"] as const).map((role) => (
        <StoryRow
          key={role}
          label={role}
          hint="single, double, triple digits and nested lists"
        >
          <div data-marker-width-role={role} className="w-full space-y-4">
            {MARKER_WIDTH_CASES.map(({ label, text }) => (
              <div key={label}>
                <div className="mb-2 text-sm text-muted-foreground">
                  {label}
                </div>
                {role === "user" ? (
                  <UserMessage text={text} />
                ) : (
                  <TimelineStage>
                    <ConversationMessageContent
                      role="assistant"
                      id="msg_marker_widths"
                      threadId="thr_demo"
                      turnId="turn_demo"
                      text={text}
                      timestamp={0}
                      attachments={null}
                      showActions={false}
                      mobileActionDisplay="inline"
                      streaming={false}
                    />
                  </TimelineStage>
                )}
              </div>
            ))}
          </div>
        </StoryRow>
      ))}
    </StoryCard>
  );
}

const OVERFLOW_CASES = [
  {
    label: "quoted table",
    text: "> | No image attachments | app only | — |\n> | --- | --- | --- |\n\nWhat does this mean?",
  },
  {
    label: "wide code",
    text:
      "```text\n" +
      "unbroken_output_".repeat(80) +
      "\n```\nWhat does this mean?",
  },
  {
    label: "long word",
    text: "unbroken".repeat(40),
  },
  { label: "tall message", text: LONG_BODY },
];

export function Overflow() {
  return (
    <StoryCard>
      {OVERFLOW_CASES.map(({ label, text }) => (
        <StoryRow key={label} label={label}>
          <div className="w-full" data-overflow-case={label}>
            <UserMessage text={text} />
          </div>
        </StoryRow>
      ))}
    </StoryCard>
  );
}
