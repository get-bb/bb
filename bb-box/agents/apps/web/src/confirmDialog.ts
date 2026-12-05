import type {
  ConfirmDialogOptions,
  ConfirmDialogVariant,
} from "@bb-box/agents-shared/types";

/** agents: a checkbox under the question, such as "Remove worktree". */
export type ConfirmDialogOption = {
  readonly label: string;
  readonly checked: boolean;
};

export type ConfirmDialogState =
  | { readonly status: "idle" }
  | {
      readonly status: "confirming";
      readonly message: string;
      readonly variant: ConfirmDialogVariant;
      readonly option?: ConfirmDialogOption;
    }
  | {
      readonly status: "closing";
      readonly message: string;
      readonly variant: ConfirmDialogVariant;
      readonly option?: ConfirmDialogOption;
    };

type PendingConfirmation = {
  readonly message: string;
  readonly variant: ConfirmDialogVariant;
  readonly option?: ConfirmDialogOption;
  readonly resolve: (confirmed: boolean, checked: boolean) => void;
};

const idleState: ConfirmDialogState = { status: "idle" };
let state: ConfirmDialogState = idleState;
let activeConfirmation: PendingConfirmation | null = null;
let queuedConfirmations: PendingConfirmation[] = [];
let registeredHostCount = 0;
const listeners = new Set<() => void>();

function publish(next: ConfirmDialogState): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

function resolvePendingConfirmations(confirmed: boolean): void {
  activeConfirmation?.resolve(confirmed, false);
  for (const confirmation of queuedConfirmations) {
    confirmation.resolve(confirmed, false);
  }
  activeConfirmation = null;
  queuedConfirmations = [];
}

export function readConfirmDialogState(): ConfirmDialogState {
  return state;
}

export function subscribeConfirmDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function registerConfirmDialogHost(): () => void {
  registeredHostCount += 1;
  let registered = true;

  return () => {
    if (!registered) return;
    registered = false;
    registeredHostCount = Math.max(0, registeredHostCount - 1);

    if (registeredHostCount === 0) {
      resolvePendingConfirmations(false);
      publish(idleState);
    }
  };
}

/**
 * An undefined result means no themed host is currently available.
 */
export function requestConfirmDialog(
  message: string,
  options?: ConfirmDialogOptions,
): Promise<boolean> | undefined {
  return enqueue(message, options?.variant ?? "default", undefined)?.then(
    ({ confirmed }) => confirmed,
  );
}

/**
 * agents: the same, with a checkbox under the question. `checked` is the box as it was when
 * the person answered. Undefined where no themed host is available.
 */
export function requestConfirmDialogWithOption(
  message: string,
  options: ConfirmDialogOptions & { readonly option: ConfirmDialogOption },
): Promise<{ confirmed: boolean; checked: boolean }> | undefined {
  return enqueue(message, options.variant ?? "default", options.option);
}

function enqueue(
  message: string,
  variant: ConfirmDialogVariant,
  option: ConfirmDialogOption | undefined,
): Promise<{ confirmed: boolean; checked: boolean }> | undefined {
  if (registeredHostCount === 0) return undefined;

  return new Promise((resolve) => {
    const pending = {
      message,
      variant,
      ...(option === undefined ? {} : { option }),
      resolve: (confirmed: boolean, checked: boolean) =>
        resolve({ confirmed, checked }),
    } satisfies PendingConfirmation;
    if (activeConfirmation || state.status === "closing") {
      queuedConfirmations.push(pending);
      return;
    }

    activeConfirmation = pending;
    publish(confirmingState(pending));
  });
}

const confirmingState = (pending: PendingConfirmation): ConfirmDialogState => ({
  status: "confirming",
  message: pending.message,
  variant: pending.variant,
  ...(pending.option === undefined ? {} : { option: pending.option }),
});

export function isConfirmDialogActive(): boolean {
  return (
    state.status !== "idle" ||
    activeConfirmation !== null ||
    queuedConfirmations.length > 0
  );
}

export function respondToConfirmDialog(
  confirmed: boolean,
  checked = false,
): void {
  if (state.status !== "confirming" || !activeConfirmation) return;

  const confirmation = activeConfirmation;
  activeConfirmation = null;
  confirmation.resolve(confirmed, checked);
  publish({ ...state, status: "closing" });
}

export function completeConfirmDialogClose(): void {
  if (state.status !== "closing") return;

  const next = queuedConfirmations.shift();
  if (!next) {
    publish(idleState);
    return;
  }

  activeConfirmation = next;
  publish(confirmingState(next));
}

export function resetConfirmDialogForTests(): void {
  resolvePendingConfirmations(false);
  registeredHostCount = 0;
  publish(idleState);
  listeners.clear();
}
