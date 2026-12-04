// do-code: plan mode is the thread's own (its `interactionMode`), switched with
// `threads.configure`. One writer per thread: switches are written one at a time in the order
// pressed, so the last one pressed is the last one written and is what the thread ends with. An
// answer to an older switch, refused or not, changes nothing a newer one has said. The page shows
// the last switch pressed until it is answered and the thread says it (or says another mode, set
// elsewhere since), and the thread's own mode from then on. While a switch is unanswered a send
// waits (`unanswered`, a hold of sendWhenFree's line): a message goes to the thread in the mode
// switched to before it.

import { flag, type Flag } from "./sendWhenFree";

/** How a switch was answered: written, or not (with why, for the person, unless `quiet`). */
export type SwitchAnswer = { ok: true } | { ok: false; error: unknown; quiet?: boolean };

export type ModeSwitch<Mode> = {
  /** The mode to show in place of the thread's own, or null for the thread's own. */
  shown(): Mode | null;
  /** Set while a switch is unanswered. */
  readonly unanswered: Flag;
  /**
   * Switch to `mode`: written with `write` once the switches before it are answered. If this one
   * is the last pressed and is refused, `refused` is told.
   */
  switchTo(
    mode: Mode,
    write: (mode: Mode) => Promise<SwitchAnswer>,
    refused: (answer: SwitchAnswer & { ok: false }) => void,
  ): void;
  /** The thread's own mode, as the page reads it now. */
  observe(mode: Mode): void;
  subscribe(listener: () => void): () => void;
};

/**
 * One thread's writer. `settleMs`: how long a switch the backend has written is shown before the
 * thread says it, at most (its word on the change can come after the answer).
 */
export function modeSwitch<Mode>(settleMs = 5_000): ModeSwitch<Mode> {
  const unanswered = flag();
  const listeners = new Set<() => void>();
  let shown: Mode | null = null;
  let writing: Mode | null = null;
  let next: {
    mode: Mode;
    write: (mode: Mode) => Promise<SwitchAnswer>;
    refused: (answer: SwitchAnswer & { ok: false }) => void;
  } | null = null;
  let threadMode: { mode: Mode } | null = null;
  // The thread's mode when the last switch was answered: shown is let go once it says another.
  let answeredOver: { mode: Mode } | null = null;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const show = (mode: Mode | null) => {
    if (settle !== undefined) clearTimeout(settle);
    settle = undefined;
    if (shown === mode) return;
    shown = mode;
    emit();
  };
  const start = (
    mode: Mode,
    write: (mode: Mode) => Promise<SwitchAnswer>,
    refused: (answer: SwitchAnswer & { ok: false }) => void,
  ) => {
    writing = mode;
    void write(mode)
      .catch((error: unknown): SwitchAnswer => ({ ok: false, error }))
      .then((answer) => answered(mode, answer, refused));
  };
  const answered = (
    mode: Mode,
    answer: SwitchAnswer,
    refused: (answer: SwitchAnswer & { ok: false }) => void,
  ) => {
    writing = null;
    const after = next;
    next = null;
    // A newer switch: it is written next, whatever this answer was, unless it asks for what was
    // just written.
    if (after !== null && !(answer.ok && after.mode === mode)) {
      start(after.mode, after.write, after.refused);
      return;
    }
    unanswered.current = false;
    if (!answer.ok) {
      show(null);
      refused(answer);
      return;
    }
    answeredOver = threadMode;
    if (threadMode !== null && threadMode.mode === mode) {
      show(null);
      return;
    }
    settle = setTimeout(() => {
      settle = undefined;
      shown = null;
      emit();
    }, settleMs);
  };
  return {
    shown: () => shown,
    unanswered,
    switchTo(mode, write, refused) {
      unanswered.current = true;
      show(mode);
      if (writing === null) start(mode, write, refused);
      else next = { mode, write, refused };
    },
    observe(mode) {
      threadMode = { mode };
      if (shown === null || unanswered.current) return;
      if (mode === shown || answeredOver === null || mode !== answeredOver.mode) show(null);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const writers = new Map<string, ModeSwitch<unknown>>();
/** The one writer of a thread's mode, kept while the page lives. */
export function modeSwitchOf<Mode>(threadId: string): ModeSwitch<Mode> {
  let writer = writers.get(threadId);
  if (writer === undefined) {
    writer = modeSwitch<unknown>();
    writers.set(threadId, writer);
  }
  return writer as ModeSwitch<Mode>;
}
