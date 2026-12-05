import {
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  ThreadId,
} from "@bb-box/agents-shared/types";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  EMPTY_TERMINAL_SCREEN,
  type TerminalScreen,
} from "@bb-box/agents-client/panels";

import { useEnvironmentQuery } from "./query";
import {
  combineTerminalSessionState,
  EMPTY_TERMINAL_SESSION_STATE,
  knownTerminalsAtom,
  terminalScreenAtom,
  type KnownTerminalSession,
  type TerminalSessionState,
  type TerminalSummary,
} from "./terminal";
import { useEnvironmentScope } from "./session";

/** How a terminal on screen is attached: the thread, its name, and how it is started. */
export interface TerminalAttachInput {
  readonly threadId: string;
  readonly terminalId: string;
  readonly cwd: string;
  readonly worktreePath?: string | null;
  readonly env?: Record<string, string>;
  readonly providerInstanceId?: string;
}

const NO_SCREEN = Atom.make<TerminalScreen>(EMPTY_TERMINAL_SCREEN).pipe(
  Atom.withLabel("agents-terminal:none"),
);

const EMPTY_KNOWN_TERMINAL_SESSIONS = Object.freeze<
  ReadonlyArray<KnownTerminalSession>
>([]);

interface TerminalMetadataIndex {
  readonly all: ReadonlyArray<TerminalSummary>;
  readonly byThreadId: ReadonlyMap<string, ReadonlyArray<TerminalSummary>>;
  readonly views: Map<ThreadId | null, ReadonlyArray<KnownTerminalSession>>;
}

const metadataIndexes = new WeakMap<
  ReadonlyArray<TerminalSummary>,
  TerminalMetadataIndex
>();
const sessionsBySummary = new WeakMap<TerminalSummary, KnownTerminalSession>();
// Reuse groups a consumer still holds without keeping old group members alive
// merely because their first summary remains in a newer metadata snapshot.
const groupsByAnchor = new WeakMap<
  TerminalSummary,
  {
    readonly all?: WeakRef<ReadonlyArray<KnownTerminalSession>>;
    readonly thread?: WeakRef<ReadonlyArray<KnownTerminalSession>>;
  }
>();

function knownSession(summary: TerminalSummary): KnownTerminalSession {
  const previous = sessionsBySummary.get(summary);
  if (previous) return previous;
  const session = {
    target: {
      threadId: ThreadId.make(summary.threadId),
      terminalId: summary.terminalId,
    },
    state: combineTerminalSessionState(summary, EMPTY_TERMINAL_SCREEN),
  };
  sessionsBySummary.set(summary, session);
  return session;
}

function terminalMetadataIndex(
  metadata: ReadonlyArray<TerminalSummary>,
): TerminalMetadataIndex {
  let index = metadataIndexes.get(metadata);
  if (!index) {
    const compare = new Intl.Collator(undefined, { numeric: true }).compare;
    const all = metadata.toSorted((left, right) =>
      compare(left.terminalId, right.terminalId),
    );
    const byThreadId = new Map<string, TerminalSummary[]>();
    for (const summary of all) {
      const group = byThreadId.get(summary.threadId);
      if (group) group.push(summary);
      else byThreadId.set(summary.threadId, [summary]);
    }
    index = { all, byThreadId, views: new Map() };
    metadataIndexes.set(metadata, index);
  }
  return index;
}

export function selectKnownTerminalSessions(
  metadata: ReadonlyArray<TerminalSummary> | null,
  threadId: ThreadId | null,
): ReadonlyArray<KnownTerminalSession> {
  if (metadata === null || metadata.length === 0) {
    return EMPTY_KNOWN_TERMINAL_SESSIONS;
  }
  const index = terminalMetadataIndex(metadata);
  const views = index.views;
  const cached = views.get(threadId);
  if (cached) return cached;
  const summaries =
    threadId === null ? index.all : index.byThreadId.get(threadId);
  if (!summaries || summaries.length === 0)
    return EMPTY_KNOWN_TERMINAL_SESSIONS;

  const anchor = summaries[0]!;
  const kind = threadId === null ? "all" : "thread";
  const previousGroups = groupsByAnchor.get(anchor);
  const previous = previousGroups?.[kind]?.deref();
  const sessions =
    previous?.length === summaries.length &&
    previous.every(
      (session, index) => session.state.summary === summaries[index],
    )
      ? previous
      : summaries.map((summary) => knownSession(summary));
  if (sessions !== previous) {
    groupsByAnchor.set(anchor, {
      ...previousGroups,
      [kind]: new WeakRef(sessions),
    });
  }
  views.set(threadId, sessions);
  return sessions;
}

export function useAttachedTerminalSession(input: {
  readonly terminal: TerminalAttachInput | null;
}): TerminalSessionState {
  const canRead = useEnvironmentScope(AuthTerminalReadScope);
  const canOperate = useEnvironmentScope(AuthTerminalOperateScope);
  const terminal = input.terminal;
  const screen = useAtomValue(
    terminal !== null && (canOperate || canRead)
      ? terminalScreenAtom(
          canOperate
            ? {
                threadId: terminal.threadId,
                terminalId: terminal.terminalId,
                cwd: terminal.cwd,
                ...(terminal.worktreePath !== undefined
                  ? { worktreePath: terminal.worktreePath }
                  : {}),
                ...(terminal.env ? { env: terminal.env } : {}),
              }
            : { threadId: terminal.threadId, terminalId: terminal.terminalId },
          !canOperate,
        )
      : NO_SCREEN,
  );
  const metadata = useEnvironmentQuery(!canRead ? null : knownTerminalsAtom);

  if (terminal === null) {
    return EMPTY_TERMINAL_SESSION_STATE;
  }
  const summary =
    (metadata.data === null
      ? null
      : terminalMetadataIndex(metadata.data)
          .byThreadId.get(terminal.threadId)
          ?.find((known) => known.terminalId === terminal.terminalId)) ?? null;
  return combineTerminalSessionState(summary, screen);
}

export function useKnownTerminalSessions(input: {
  readonly threadId: ThreadId | null;
}): ReadonlyArray<KnownTerminalSession> | null {
  const canRead = useEnvironmentScope(AuthTerminalReadScope);
  const metadata = useEnvironmentQuery(!canRead ? null : knownTerminalsAtom);
  return metadata.data === null || metadata.error !== null
    ? null
    : selectKnownTerminalSessions(metadata.data, input.threadId);
}

const NO_TERMINAL_IDS: ReadonlyArray<string> = [];

/**
 * agents: no terminal the page knows says whether a subprocess is running in it (`summaryOf`
 * in state/terminal.ts makes every one with none), so there is nothing to read: every sidebar
 * row followed the known terminals to be told, each time, that none is running.
 */
export function useThreadRunningTerminalIds(_input: {
  readonly threadId: ThreadId | null;
}): ReadonlyArray<string> {
  return NO_TERMINAL_IDS;
}
