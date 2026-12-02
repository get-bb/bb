/**
 * do-code: the agent's session drawn inside a thread (docs/proposals/channels.md, sections 4 and
 * 15): its work folded to one quiet line above each of its replies (opened, the timeline's own
 * rows), what it is doing now where its next reply will be, what it waits on a person for,
 * answerable in the thread, and the line above the reply box: whose sign-in pays, and Stop; the
 * model and effort are the reply box's (`threads.configure`). Followed by its id with the stores the page has for any thread (state/threadViews.ts, state/entities.ts).
 */
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu, type DropdownMenuItemData } from "@astryxdesign/core/DropdownMenu";
import { IconButton } from "@astryxdesign/core/IconButton";
import type { ModelCatalog } from "@do-code/client/appSettings";
import type { ChannelSession, ModelOption, ThinkingLevel, ThreadSummary } from "@do-code/protocol";
import type { RuntimeRequestId, ThreadId } from "@do-code/shared/types";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import {
  ChevronDownIcon,
  FileDiffIcon,
  GlobeIcon,
  MoreHorizontalIcon,
  TerminalIcon,
} from "~/lib/icons";
import { formatDiffCount } from "~/model/diffCount";
import { scopeThreadRef } from "~/model/environment";
import { defaultThinkingOf, thinkingLevelsOf } from "../../models";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "../../pendingUserInput";
import { deriveTimelineEntriesFromVisibleTurnItems, type WorkLogEntry } from "../../session-logic";
import { modelCatalogAtom } from "../../state/appSettings";
import { useThreadShell, useThreadVisibleTurnItems } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { requestAnswers, threadCommands } from "../../state/threadCommands";
import { stopThreadCommand, useThreadChat, type ThreadChat } from "../../state/threadViews";
import { useAtomCommand } from "../../state/use-atom-command";
import { repositoryStatusAtom } from "../../state/vcs";
import { pendingRequestsOf, type PendingUserInput } from "../../threadRequests";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { ComposerPendingApprovalPanel } from "../chat/ComposerPendingApprovalPanel";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { ThinkingPicker } from "../chat/ThinkingPicker";
import { TimelineCards, TimelineWorkSteps } from "../chat/MessagesTimeline";
import { describeWork } from "../chat/workHeadline";
import { api, errorMessage, useApiQuery } from "../docode/api";
import { toastManager } from "~/toasts";
import { Face, useNow, useTimeOf } from "./ChannelMessage";
import {
  agentMessageId,
  foldWork,
  modelsFor,
  pausedLine,
  payerWords,
  sessionStatusOf,
  takeoverChoice,
  type FoldedWork,
  type SessionCard,
} from "./session.logic";

/* ---------- the session as the page follows it ---------- */

export type SessionView = {
  readonly id: string;
  readonly chat: ThreadChat;
  readonly status: ReturnType<typeof sessionStatusOf>;
  /** Its work, folded above the agent's replies in the thread and after the last. */
  readonly folded: FoldedWork;
  /** The key of each reply's message in the session, by the reply's id in the place. */
  readonly keyOfReply: ReadonlyMap<string, string>;
  readonly workspaceRoot: string | undefined;
};

const NO_KEYS: ReadonlyMap<string, string> = new Map();

/**
 * Follow a thread's session while it is drawn: its state, its rows, and its work folded above
 * the agent's replies that are in the thread (`replyIds`, the ids of the agent's replies there).
 */
export function useSessionView(
  session: ChannelSession | null,
  replyIds: readonly string[],
): SessionView | null {
  const id = session?.id ?? null;
  const chat = useThreadChat(id);
  const ref = useMemo(() => (id === null ? null : scopeThreadRef(id as ThreadId)), [id]);
  const items = useThreadVisibleTurnItems(ref);
  const shell = useThreadShell(ref);
  const entries = useMemo(
    () =>
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: items,
        optimisticMessages: [],
      }),
    [items],
  );
  // Which of the session's messages each of the agent's replies in the place is.
  const [keys, setKeys] = useState<{ id: string | null; keys: ReadonlyMap<string, string> }>({
    id: null,
    keys: NO_KEYS,
  });
  const messages = chat.state?.messages;
  const idOf = chat.idOf;
  useEffect(() => {
    if (id === null || messages === undefined) return;
    let alive = true;
    const said = messages.filter((one) => one.role === "assistant" && one.status === "done");
    void Promise.all(
      said.map(async (one) => [await agentMessageId(id, one.id), idOf(one.id)] as const),
    ).then((pairs) => {
      if (alive) setKeys({ id, keys: new Map(pairs) });
    });
    return () => {
      alive = false;
    };
  }, [id, messages, idOf]);
  const keyOfReply = keys.id === id ? keys.keys : NO_KEYS;
  const shownKey = replyIds.join("\n");
  const folded = useMemo(() => {
    if (keyOfReply === NO_KEYS) return foldWork(entries);
    const shown = new Set(shownKey.split("\n").map((reply) => keyOfReply.get(reply)));
    return foldWork(entries, (key) => shown.has(key));
  }, [entries, keyOfReply, shownKey]);
  if (id === null || session === null) return null;
  const status = sessionStatusOf(chat.summary, session);
  const workspaceRoot = shell?.worktreePath ?? undefined;
  return {
    id,
    chat,
    status,
    folded,
    keyOfReply,
    workspaceRoot,
  };
}

/* ---------- the agent's work, folded to a line ---------- */

/**
 * What the agent did before it spoke, as one quiet line ("Edited 3 files, ran 6 commands") that
 * opens to its steps, drawn as the session's own timeline draws a turn's work.
 */
export function SessionWork(props: {
  readonly sessionId: string;
  readonly entries: readonly WorkLogEntry[];
  /** The cards among the work (a request for secrets, a page), drawn under the line, unfolded. */
  readonly cards?: readonly SessionCard[];
  readonly workspaceRoot: string | undefined;
  /** Still going: the line shimmers, and says so where nothing was done yet. */
  readonly live?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { resolvedTheme } = useTheme();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const navigate = useNavigate();
  const headline = describeWork(props.entries as WorkLogEntry[]);
  const words = headline?.text ?? (props.live ? "Working" : null);
  const cards =
    props.cards === undefined || props.cards.length === 0 ? null : (
      <div className="ch-cards" data-channels-cards="">
        <TimelineCards
          entries={props.cards}
          threadRef={scopeThreadRef(props.sessionId as ThreadId)}
          workspaceRoot={props.workspaceRoot}
          resolvedTheme={resolvedTheme}
          timestampFormat={timestampFormat}
          onOpenThread={(threadId) => void navigate({ to: "/$threadId", params: { threadId } })}
        />
      </div>
    );
  if (words === null) return cards;
  return (
    <>
      <div className="ch-work" data-open={open ? "" : undefined} data-channels-work="">
        <button
          type="button"
          className="ch-work-line"
          aria-expanded={open}
          data-live={props.live ? "" : undefined}
          disabled={props.entries.length === 0}
          onClick={() => setOpen((was) => !was)}
        >
          <span className="ch-work-words">{words}</span>
          {props.entries.length === 0 ? null : (
            <ChevronDownIcon className="ch-work-chevron size-3.5" aria-hidden />
          )}
        </button>
        {open && props.entries.length > 0 ? (
          <div className="ch-work-steps">
            <TimelineWorkSteps
              entries={props.entries as WorkLogEntry[]}
              threadRef={scopeThreadRef(props.sessionId as ThreadId)}
              workspaceRoot={props.workspaceRoot}
              resolvedTheme={resolvedTheme}
              timestampFormat={timestampFormat}
              onOpenThread={(threadId) => void navigate({ to: "/$threadId", params: { threadId } })}
            />
          </div>
        ) : null}
      </div>
      {cards}
    </>
  );
}

/**
 * Where the agent's next reply will be, while it works: its face, and its work so far as the
 * folded line, shimmering.
 */
export function SessionNow(props: { readonly view: SessionView; readonly small?: boolean }) {
  const { view } = props;
  const working = view.status === "working";
  // At rest, what a run did after its last word (it was stopped, or failed) is still shown,
  // where there is anything to say of it.
  if (
    !working &&
    describeWork(view.folded.after as WorkLogEntry[]) === null &&
    view.folded.cardsAfter.length === 0
  )
    return null;
  return (
    <article className="ch-message" data-small={props.small ? "" : undefined} data-channels-now="">
      <div className="ch-gutter">
        <Face author={{ kind: "agent", id: view.id, name: "Agent" }} size={props.small ? 32 : 36} />
      </div>
      <div className="ch-main">
        <header className="ch-message-head">
          <span className="ch-name">Agent</span>
        </header>
        <SessionWork
          sessionId={view.id}
          entries={view.folded.after}
          cards={view.folded.cardsAfter}
          workspaceRoot={view.workspaceRoot}
          live={working}
        />
      </div>
    </article>
  );
}

/* ---------- what it waits on a person for ---------- */

/**
 * An approval or a question the session waits on, at the end of the thread. Whether its owner's
 * stored credentials are used is theirs alone to say: anyone else is told it waits for them.
 */
export function SessionRequests(props: {
  readonly view: SessionView;
  readonly canWrite: boolean;
  readonly me: string;
  readonly nameOf: (userId: string) => string;
}) {
  const { view } = props;
  const state = view.chat.state;
  const requests = state === undefined ? null : pendingRequestsOf(state);
  const answer = useAtomCommand(requestAnswers.answer);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  if (requests === null || !props.canWrite) return null;
  const approval = requests.approvals[0];
  const question = requests.userInputs[0];
  if (approval === undefined && question === undefined) return null;
  const ownerId = view.chat.summary?.ownerId ?? null;
  const first = approval?.requestId ?? question?.requestId;
  const ownersAlone =
    state?.requests.some((one) => one.id === first && one.plugin === "credentials") === true;
  if (ownersAlone && ownerId !== props.me) {
    const owner = ownerId === null ? "its owner" : props.nameOf(ownerId).split(/\s+/u)[0];
    return (
      <div className="ch-held-back" data-channels-request-owner="">
        Waiting for {owner} to say whether their stored credentials are used here.
      </div>
    );
  }
  const pending = requests.approvals.length + requests.userInputs.length;
  const decide = async (requestId: RuntimeRequestId, decision: string) => {
    setBusy((was) => new Set(was).add(requestId));
    await answer({ threadId: view.id, requestId, decision: decision as never });
    setBusy((was) => {
      const next = new Set(was);
      next.delete(requestId);
      return next;
    });
  };
  return (
    <div className="ch-request" data-channels-request="">
      {approval !== undefined ? (
        <>
          <ComposerPendingApprovalPanel approval={approval} pendingCount={pending} />
          <div className="ch-request-actions">
            <ComposerPendingApprovalActions
              requestId={approval.requestId}
              isResponding={busy.has(approval.requestId)}
              options={approval.options}
              link={approval.link}
              onRespondToApproval={decide}
            />
          </div>
        </>
      ) : question !== undefined ? (
        <SessionQuestion key={question.requestId} sessionId={view.id} prompt={question} />
      ) : null}
    </div>
  );
}

/**
 * A question of the agent's, answered in the thread: a choice is the answer, or the person's own
 * words where the question takes them. The composer's question panel is the composer's (its
 * shortcuts and drafts are the session's composer's), so the thread asks with a card of its own.
 */
function SessionQuestion(props: { readonly sessionId: string; readonly prompt: PendingUserInput }) {
  const { prompt } = props;
  const answer = useAtomCommand(requestAnswers.answer);
  const dismiss = useAtomCommand(requestAnswers.dismiss);
  const [drafts, setDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [sending, setSending] = useState(false);
  const send = async (next: Record<string, PendingUserInputDraftAnswer>) => {
    const answers = buildPendingUserInputAnswers(prompt.questions, next);
    if (answers === null) return;
    setSending(true);
    await answer({ threadId: props.sessionId, requestId: prompt.requestId, answers });
    setSending(false);
  };
  const single = prompt.questions.length === 1 && prompt.questions[0]?.multiSelect === false;
  return (
    <div className="ch-question" role="group" aria-label="Question">
      {prompt.questions.map((question) => {
        const draft = drafts[question.id];
        return (
          <div key={question.id} className="ch-question-one">
            <p className="ch-question-text">{question.question}</p>
            {question.options.length > 0 ? (
              <div className="ch-request-actions">
                {question.options.map((option) => {
                  const value = option.value ?? option.label;
                  const chosen = draft?.selectedOptionValues?.includes(value) ?? false;
                  return (
                    <Button
                      key={value}
                      size="sm"
                      variant={chosen ? "primary" : "secondary"}
                      label={option.label}
                      isDisabled={sending}
                      onClick={() => {
                        const next = {
                          ...drafts,
                          [question.id]: togglePendingUserInputOptionSelection(
                            question,
                            draft,
                            value,
                          ),
                        };
                        setDrafts(next);
                        if (single) void send(next);
                      }}
                    />
                  );
                })}
              </div>
            ) : null}
            {question.allowCustomAnswer === false ? null : (
              <input
                className="ch-question-own"
                aria-label="Your answer"
                placeholder={question.options.length > 0 ? "Or say something else" : "Your answer"}
                value={draft?.customAnswer ?? ""}
                disabled={sending}
                onChange={(event) =>
                  setDrafts({
                    ...drafts,
                    [question.id]: setPendingUserInputCustomAnswer(draft, event.target.value),
                  })
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void send(drafts);
                  }
                }}
              />
            )}
          </div>
        );
      })}
      <div className="ch-request-actions">
        {single && (prompt.questions[0]?.options.length ?? 0) > 0 ? null : (
          <Button
            size="sm"
            variant="primary"
            label="Answer"
            isDisabled={sending || buildPendingUserInputAnswers(prompt.questions, drafts) === null}
            onClick={() => void send(drafts)}
          />
        )}
        {prompt.dismissible ? (
          <Button
            size="sm"
            variant="ghost"
            label="Skip"
            isDisabled={sending}
            onClick={() => void dismiss({ threadId: props.sessionId, requestId: prompt.requestId })}
          />
        ) : null}
      </div>
    </div>
  );
}

/* ---------- the model and effort ---------- */

/**
 * The model and effort, drawn by the same controls a thread's composer has (ProviderModelPicker
 * and ThinkingPicker): the model's picker, then its efforts where it offers any. A model that does
 * not offer the effort that was picked falls back to its own default.
 */
export function SessionModelControls(props: {
  readonly catalog: ModelCatalog | null;
  readonly model: string;
  readonly thinking: ThinkingLevel | undefined;
  readonly onChange: (model: string, thinking: ThinkingLevel | undefined) => void;
  readonly disabled?: boolean;
  readonly size?: "xs" | "sm";
}) {
  const levels = thinkingLevelsOf(props.catalog, props.model);
  return (
    <span className="ch-model-controls" data-channels-model={props.model}>
      <ProviderModelPicker
        compact={false}
        catalog={props.catalog}
        model={props.model}
        size={props.size ?? "sm"}
        disabled={props.disabled === true}
        triggerClassName="min-w-13"
        onModelChange={(model) => {
          const offered = thinkingLevelsOf(props.catalog, model);
          props.onChange(
            model,
            props.thinking !== undefined && offered.includes(props.thinking)
              ? props.thinking
              : defaultThinkingOf(props.catalog, model),
          );
        }}
      />
      <ThinkingPicker
        levels={levels}
        thinking={props.thinking}
        defaultThinking={defaultThinkingOf(props.catalog, props.model)}
        size={props.size ?? "sm"}
        disabled={props.disabled === true}
        triggerClassName="-ms-1.5 ps-1.5 font-normal text-muted-foreground [&_[data-composer-control-icon]]:hidden"
        onChange={(thinking) => props.onChange(props.model, thinking)}
      />
    </span>
  );
}

/* ---------- what someone else's session can run ---------- */

/**
 * The models a session's owner can run, as the server says (`models.list` with its id), for the
 * picker of someone else's session; null while it has not said, and for the person's own.
 */
export function useOwnerModels(
  summary: ThreadSummary | undefined,
  me: string,
): readonly ModelOption[] | null {
  const ownerId = summary?.ownerId ?? null;
  const key = summary === undefined || ownerId === me ? null : `${summary.id}:${ownerId}`;
  const query = useApiQuery(key, (signal) =>
    api.get<{ models: ModelOption[] }>("/models", {
      query: { threadId: summary?.id ?? "" },
      signal,
    }),
  );
  return key === null ? null : (query.data?.models ?? null);
}

/* ---------- a session that waits for someone to pay ---------- */

/**
 * Where the next reply would be, in a session that waits for a payer: why (whose sign-in, which
 * provider), one line of what happens now, "Continue on mine" and beside it the model it would
 * carry on with, a quiet button that opens the person's own models.
 */
export function SessionPaused(props: {
  readonly view: SessionView;
  readonly canWrite: boolean;
  /** "#storefront", or null in a direct message. */
  readonly place: string | null;
  readonly small?: boolean;
}) {
  const { view } = props;
  const summary = view.chat.summary;
  const pause = summary?.paused;
  const catalog = useAtomValue(modelCatalogAtom);
  const now = useNow();
  const timeOf = useTimeOf();
  const [chosen, setChosen] = useState<{
    model: string;
    thinking: ThinkingLevel | undefined;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  if (summary === undefined || pause === undefined || view.status !== "paused") return null;
  const choice = takeoverChoice(catalog, summary, chosen);
  const carryOn = () => {
    setBusy(true);
    void api
      .post(`/threads/${encodeURIComponent(view.id)}/take-over`, {
        ...(choice === null ? {} : { model: choice.model }),
        ...(choice?.thinking === undefined ? {} : { thinking: choice.thinking }),
      })
      .catch((error: unknown) => {
        void toastManager.add({
          type: "error",
          title: "Could not carry it on",
          description: errorMessage(error),
        });
      })
      .then(() => setBusy(false));
  };
  return (
    <div
      className="ch-paused"
      data-small={props.small ? "" : undefined}
      role="status"
      data-channels-paused={pause.kind}
    >
      <p className="ch-paused-reason">{pause.reason}</p>
      <p className="ch-paused-line">
        {pausedLine({ pause, place: props.place, now, time: timeOf })}
      </p>
      {props.canWrite ? (
        <div className="ch-paused-actions">
          <Button
            label="Continue on mine"
            size="sm"
            variant="primary"
            isDisabled={busy}
            onClick={carryOn}
          />
          {choice === null ? null : (
            <SessionModelControls
              catalog={catalog}
              model={choice.model}
              thinking={choice.thinking}
              onChange={(model, thinking) => setChosen({ model, thinking })}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

/** The row in a thread that says who took its session over and pays for it from then on. */
export function TakeoverRow(props: { readonly name: string; readonly me: boolean }) {
  return (
    <div className="ch-takeover" data-channels-takeover="">
      {props.me ? "You took this over" : `${props.name} took this over`}, on{" "}
      {props.me ? "your" : "their"} own sign-in
    </div>
  );
}

/* ---------- the line above the reply box ---------- */

/**
 * One line above the reply box: whose sign-in it runs on, whether only mentions reach it, and Stop while it works. What it is doing is the thread's to say, where its
 * next reply will be (SessionNow), so the line does not say it again.
 */
export function SessionLine(props: {
  readonly view: SessionView;
  readonly me: string;
  readonly nameOf: (userId: string) => string;
  readonly quiet: boolean;
  readonly canWrite: boolean;
}) {
  const { view } = props;
  const summary = view.chat.summary;
  const stop = useAtomCommand(stopThreadCommand);
  return (
    <div className="ch-session-line" data-channels-session-line={view.status}>
      <span className="flex-1" />
      {/* The model and effort are the reply box's, as a thread's are its composer's. */}
      <span className="ch-session-meta">
        {props.quiet ? (
          <span className="ch-session-quiet" data-channels-quiet="">
            Only when mentioned
          </span>
        ) : null}
        {summary === undefined ? null : (
          <span className="ch-session-payer" data-channels-payer="">
            {payerWords(summary.ownerId ?? "", props.me, props.nameOf)}
          </span>
        )}
      </span>
      {view.status === "working" && props.canWrite ? (
        <Button
          label="Stop"
          size="sm"
          variant="ghost"
          onClick={() => void stop({ threadId: view.id as ThreadId })}
        />
      ) : null}
    </div>
  );
}

/** The model and effort a session runs on, as its reply box's controls show and change them. */
export type SessionModel = {
  readonly catalog: ModelCatalog | null;
  readonly model: string;
  readonly thinking: ThinkingLevel | undefined;
  readonly disabled: boolean;
  readonly onChange: (model: string, thinking: ThinkingLevel | undefined) => void;
};

/**
 * A session's model and effort for its reply box (`threads.configure` when changed), offering
 * what its payer can run; undefined until its row is known.
 */
export function useSessionModel(
  view: SessionView | null,
  me: string,
  canWrite: boolean,
): SessionModel | undefined {
  const summary = view?.chat.summary;
  const catalog = useAtomValue(modelCatalogAtom);
  const configure = useAtomCommand(threadCommands.configure);
  const owners = useOwnerModels(summary, me);
  if (view === null || summary === undefined) return undefined;
  return {
    catalog: modelsFor(catalog, summary.ownerId === me, owners, summary.model),
    model: summary.model,
    thinking: summary.thinking,
    disabled: !canWrite,
    onChange: (model, thinking) =>
      void configure({
        threadId: view.id,
        model: { model, ...(thinking === undefined ? {} : { thinking }) },
      }),
  };
}

/* ---------- the diff, the terminal and the preview ---------- */

export type SessionPanel = "diff" | "terminal" | "preview";

/**
 * The session's diff with its counts, its terminal and its preview: three quiet buttons. On a
 * phone (`compact`) the diff alone, and the terminal and the preview in a "more" menu with
 * whatever else the thread offers there (`menu`); `"menu"` puts the diff in the menu too, for a
 * header with a title to keep.
 */
export function SessionHeadButtons(props: {
  readonly sessionId: string;
  readonly open: (panel: SessionPanel) => void;
  readonly extra?: ReactNode;
  readonly compact?: boolean | "menu";
  /** On a phone: the thread's own rows, after the terminal and the preview in its menu. */
  readonly menu?: readonly DropdownMenuItemData[];
}) {
  const shell = useThreadShell(scopeThreadRef(props.sessionId as ThreadId));
  const status = useEnvironmentQuery(
    shell?.worktreePath ? repositoryStatusAtom(shell.worktreePath) : null,
  ).data;
  const changes = status?.repository === true ? status : null;
  const diff =
    changes === null ? null : (
      <Button
        size={props.compact ? "md" : "sm"}
        variant="ghost"
        tooltip="Diff"
        icon={<FileDiffIcon className="size-4" />}
        label={`+${formatDiffCount(changes.added)} −${formatDiffCount(changes.removed)}`}
        onClick={() => props.open("diff")}
      />
    );
  if (props.compact === "menu")
    return (
      <span className="ch-head-buttons" data-channels-session-buttons="">
        <SessionMoreMenu
          open={props.open}
          diff={
            changes === null
              ? null
              : `Diff +${formatDiffCount(changes.added)} −${formatDiffCount(changes.removed)}`
          }
          items={props.menu ?? []}
        />
      </span>
    );
  if (props.compact)
    return (
      <span className="ch-head-buttons" data-channels-session-buttons="">
        {diff}
        <SessionMoreMenu open={props.open} diff={null} items={props.menu ?? []} />
      </span>
    );
  return (
    <span className="ch-head-buttons" data-channels-session-buttons="">
      {diff}
      <IconButton
        label="Terminal"
        tooltip="Terminal"
        variant="ghost"
        size="sm"
        icon={<TerminalIcon className="size-4" />}
        onClick={() => props.open("terminal")}
      />
      <IconButton
        label="Preview"
        tooltip="Preview"
        variant="ghost"
        size="sm"
        icon={<GlobeIcon className="size-4" />}
        onClick={() => props.open("preview")}
      />
      {props.extra}
    </span>
  );
}

/**
 * On a phone: the session's terminal and preview in one menu (its diff first, where `diff` says
 * its counts), before the thread's own rows.
 */
function SessionMoreMenu(props: {
  readonly open: (panel: SessionPanel) => void;
  readonly diff: string | null;
  readonly items: readonly DropdownMenuItemData[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      presentation="adaptive"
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
          size="lg"
          icon={<MoreHorizontalIcon className="size-4" />}
        />
      )}
      items={[
        ...(props.diff === null
          ? []
          : [
              {
                label: props.diff,
                icon: <FileDiffIcon className="size-4" />,
                onClick: () => props.open("diff"),
              },
            ]),
        {
          label: "Terminal",
          icon: <TerminalIcon className="size-4" />,
          onClick: () => props.open("terminal"),
        },
        {
          label: "Preview",
          icon: <GlobeIcon className="size-4" />,
          onClick: () => props.open("preview"),
        },
        ...props.items,
      ]}
    />
  );
}

/* ---------- a panel asked for from beside a place ---------- */

const asked = new Map<string, SessionPanel>();

/** Ask for a session's panel to open once it is the page's main column (ChannelSessionColumn). */
export function askForPanel(sessionId: string, panel: SessionPanel) {
  asked.set(sessionId, panel);
}

/** The panel asked for a session, once. */
export function takePanel(sessionId: string): SessionPanel | undefined {
  const panel = asked.get(sessionId);
  asked.delete(sessionId);
  return panel;
}
