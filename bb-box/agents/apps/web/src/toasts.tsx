/**
 * The app's toasts, shown by Astryx's toast stack (`useToast`, `ToastViewport`).
 *
 * Toasts are raised from anywhere (event handlers, coordinators, plain modules), so they live in
 * a small store here: `toastManager.add` returns an id that `update` and `close` take. The host
 * (`<ToastHost/>`, under the router) shows the ones that belong on screen: a toast tied to a
 * thread is shown only while that thread is open, and comes back if it is opened again.
 */
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Spinner } from "@astryxdesign/core/Spinner";
import {
  ToastViewport,
  useToast,
  type ToastDismissFn,
} from "@astryxdesign/core/Toast";
import type { ScopedThreadRef, ThreadId } from "@bb-box/agents-shared/types";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { useComposerDraftStore } from "./composerDraftStore";
import { useCopyToClipboard } from "./hooks/useCopyToClipboard";
import { useThreadRouteTarget } from "./hooks/useThreadRouteTarget";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CopyIcon,
  InfoIcon,
  TriangleAlertIcon,
  XIcon,
} from "./lib/icons";
import { cn } from "./lib/utils";

export type ToastType = "error" | "warning" | "success" | "info" | "loading";

/** The toast's one action button. `children` is its label; none (or null) shows no button. */
export type ToastActionProps = {
  readonly children?: ReactNode;
  readonly onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly "aria-label"?: string;
  readonly "data-testid"?: string;
};

export type ThreadToastData = {
  /** Shown only while this thread is open. */
  threadRef?: ScopedThreadRef | null;
  threadId?: ThreadId | null;
  leadingIcon?: ReactNode;
  /** Called when the person closes the toast. */
  onClose?: (() => void) | undefined;
  /** An error's description gets a copy button unless this is set. */
  hideCopyButton?: boolean;
  expandableContent?: ReactNode;
  expandableLabels?: { expand?: string; collapse?: string };
  expandableDescriptionTrigger?: boolean;
  actionVariant?: "default" | "destructive" | "outline" | "ghost" | "secondary";
};

export type ToastOptions = {
  /** A fixed id: adding again with it replaces the toast instead of stacking another. */
  id?: string;
  type?: ToastType;
  title?: ReactNode;
  description?: ReactNode;
  /** Milliseconds before it goes by itself; 0 keeps it until closed. */
  timeout?: number;
  priority?: "low" | "high";
  actionProps?: ToastActionProps;
  data?: ThreadToastData;
};

export type ToastId = string;

type ToastRecord = ToastOptions & {
  readonly id: ToastId;
  readonly version: number;
};

// ── The store ─────────────────────────────────────────────────────────────────

let records: ReadonlyArray<ToastRecord> = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getRecords() {
  return records;
}

/** `update` leaves out keys whose value is undefined, as `add` would not have set them. */
function definedEntries(options: Partial<ToastOptions>): Partial<ToastOptions> {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  ) as Partial<ToastOptions>;
}

export const toastManager = {
  add(options: ToastOptions): ToastId {
    const id = options.id ?? `toast-${nextId++}`;
    const existing = records.find((record) => record.id === id);
    records = existing
      ? records.map((record) =>
          record.id === id
            ? { ...options, id, version: record.version + 1 }
            : record,
        )
      : [...records, { ...options, id, version: 0 }];
    emit();
    return id;
  },
  update(id: ToastId, options: Partial<ToastOptions>): void {
    let changed = false;
    records = records.map((record) => {
      if (record.id !== id) return record;
      changed = true;
      return {
        ...record,
        ...definedEntries(options),
        id,
        version: record.version + 1,
      };
    });
    if (changed) emit();
  },
  close(id: ToastId): void {
    const before = records.length;
    records = records.filter((record) => record.id !== id);
    if (records.length !== before) emit();
  },
};

/** Defined `actionProps` that take a previous action away on `toastManager.update`. */
export const hiddenToastActionProps = {
  children: null,
} as const satisfies ToastActionProps;

export type StackedThreadToastOptions = ToastOptions & {
  title: ReactNode;
  type: ToastType;
  actionVariant?: ThreadToastData["actionVariant"];
};

/** A toast whose action sits under its text, at the end. */
export function stackedThreadToast(
  options: StackedThreadToastOptions,
): ToastOptions {
  const { actionVariant, data, ...rest } = options;
  return {
    ...rest,
    data: {
      ...data,
      ...(actionVariant !== undefined ? { actionVariant } : {}),
    },
  };
}

/** A toast confirming a copy. */
export function showCopiedToast(error?: Error) {
  toastManager.add(
    error === undefined
      ? { type: "success", title: "Copied", timeout: 1500 }
      : { type: "error", title: "Failed to copy", description: error.message },
  );
}

export function hasVisibleToastAction(
  actionProps: ToastActionProps | undefined,
): boolean {
  const children = actionProps?.children;
  return children != null && children !== false && children !== "";
}

export function shouldRenderThreadScopedToast(
  data:
    | { threadRef?: ScopedThreadRef | null; threadId?: ThreadId | null }
    | undefined,
  activeThreadRef: ScopedThreadRef | null,
): boolean {
  if (data?.threadRef) {
    return (
      activeThreadRef !== null &&
      data.threadRef.threadId === activeThreadRef.threadId
    );
  }
  const toastThreadId = data?.threadId;
  if (!toastThreadId) return true;
  return activeThreadRef?.threadId === toastThreadId;
}

// ── What a toast looks like ───────────────────────────────────────────────────

function ToastIcon({
  type,
  leadingIcon,
}: {
  type: ToastType | undefined;
  leadingIcon?: ReactNode;
}) {
  if (leadingIcon)
    return (
      <span className="flex h-lh w-4 shrink-0 items-center">{leadingIcon}</span>
    );
  if (type === "loading") {
    return (
      <span className="flex h-lh w-4 shrink-0 items-center">
        <Spinner size="sm" label="Working" />
      </span>
    );
  }
  const Icon =
    type === "error"
      ? CircleAlertIcon
      : type === "warning"
        ? TriangleAlertIcon
        : type === "success"
          ? CircleCheckIcon
          : type === "info"
            ? InfoIcon
            : null;
  if (Icon === null) return null;
  return (
    <span className="flex h-lh w-4 shrink-0 items-center">
      <Icon
        aria-hidden
        className={cn(
          "size-4",
          type === "error" && "text-destructive-foreground",
          type === "warning" && "text-warning-foreground",
          type === "success" && "text-success-foreground",
          type === "info" && "text-info-foreground",
        )}
      />
    </span>
  );
}

function CopyErrorButton({ text }: { text: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: "error-message",
  });
  return (
    <IconButton
      label={isCopied ? "Copied error" : "Copy error"}
      tooltip={isCopied ? "Copied error" : "Copy error"}
      size="sm"
      variant="ghost"
      icon={
        isCopied ? (
          <CheckIcon className="size-3.5" />
        ) : (
          <CopyIcon className="size-3.5" />
        )
      }
      onClick={() => copyToClipboard(text)}
    />
  );
}

function ToastDetails({ data }: { data: ThreadToastData }) {
  const [open, setOpen] = useState(false);
  const labels = data.expandableLabels ?? {};
  const label = open
    ? (labels.collapse ?? "Hide details")
    : (labels.expand ?? "Show details");
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-1 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        onClick={() => setOpen((value) => !value)}
      >
        {open ? (
          <ChevronUpIcon className="size-3.5" />
        ) : (
          <ChevronDownIcon className="size-3.5" />
        )}
        {label}
      </button>
      {open ? (
        <div className="mt-1.5 max-h-40 overflow-y-auto overscroll-contain select-text">
          {data.expandableContent}
        </div>
      ) : null}
    </div>
  );
}

function actionVariantOf(
  variant: ThreadToastData["actionVariant"],
): "primary" | "secondary" | "ghost" | "destructive" {
  switch (variant) {
    case "destructive":
      return "destructive";
    case "ghost":
      return "ghost";
    case "outline":
    case "secondary":
      return "secondary";
    default:
      return "primary";
  }
}

function ToastContent({
  record,
  close,
}: {
  record: ToastRecord;
  close: () => void;
}) {
  const data = record.data ?? {};
  const copyText =
    record.type === "error" &&
    typeof record.description === "string" &&
    !data.hideCopyButton
      ? record.description
      : null;
  const action = record.actionProps;
  const showAction = hasVisibleToastAction(action);
  return (
    <div
      className="flex w-full min-w-0 items-start gap-2.5 text-sm"
      data-toast-type={record.type}
      data-slot="toast"
    >
      <ToastIcon type={record.type} leadingIcon={data.leadingIcon} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {record.title != null ? (
          <div
            className="min-w-0 font-medium wrap-break-word"
            data-slot="toast-title"
          >
            {record.title}
          </div>
        ) : null}
        {record.description != null ? (
          <div
            className={cn(
              "min-w-0 wrap-break-word select-text",
              // An error's toast is drawn on red: its words in the title's color, not grey on
              // red, which could not be read.
              record.type === "error" ? "opacity-90" : "text-muted-foreground",
              record.type === "error" &&
                typeof record.description === "string" &&
                record.description.length > 180 &&
                "line-clamp-4",
            )}
            data-slot="toast-description"
          >
            {record.description}
          </div>
        ) : null}
        {data.expandableContent ? <ToastDetails data={data} /> : null}
        {showAction ? (
          <div className="mt-1.5 flex justify-end">
            <Button
              label={
                typeof action?.children === "string"
                  ? action.children
                  : "Action"
              }
              size="sm"
              variant={actionVariantOf(data.actionVariant)}
              isDisabled={action?.disabled ?? false}
              data-slot="toast-action"
              {...(action?.["data-testid"]
                ? { "data-testid": action["data-testid"] }
                : {})}
              onClick={(event) =>
                action?.onClick?.(event as ReactMouseEvent<HTMLButtonElement>)
              }
            >
              {action?.children}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="-me-1 -mt-0.5 flex shrink-0 items-center gap-0.5">
        {copyText !== null ? <CopyErrorButton text={copyText} /> : null}
        <IconButton
          label="Close"
          size="sm"
          variant="ghost"
          icon={<XIcon className="size-3.5" />}
          onClick={close}
        />
      </div>
    </div>
  );
}

// ── The host ──────────────────────────────────────────────────────────────────

function useActiveThreadRef(): ScopedThreadRef | null {
  const routeTarget = useThreadRouteTarget();
  const draftSession = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft"
      ? store.getDraftSession(routeTarget.draftId)
      : null,
  );
  if (routeTarget?.kind === "server") return routeTarget.threadRef;
  if (routeTarget?.kind === "draft" && draftSession)
    return { threadId: draftSession.threadId };
  return null;
}

function autoHideOf(record: ToastRecord): {
  isAutoHide: boolean;
  autoHideDuration?: number;
} {
  if (record.type === "loading" || record.timeout === 0)
    return { isAutoHide: false };
  if (record.timeout !== undefined)
    return { isAutoHide: true, autoHideDuration: record.timeout };
  // Errors stay until they are read and closed, as Astryx's do.
  if (record.type === "error") return { isAutoHide: false };
  return { isAutoHide: true, autoHideDuration: 5000 };
}

function ToastSync() {
  const showToast = useToast();
  const all = useSyncExternalStore(subscribe, getRecords, getRecords);
  const activeThreadRef = useActiveThreadRef();
  const shown = useRef(
    new Map<ToastId, { version: number; dismiss: ToastDismissFn }>(),
  );

  useEffect(() => {
    const visible = all.filter((record) =>
      shouldRenderThreadScopedToast(record.data, activeThreadRef),
    );
    const visibleIds = new Set(visible.map((record) => record.id));
    for (const [id, entry] of shown.current) {
      if (!visibleIds.has(id)) {
        shown.current.delete(id);
        entry.dismiss();
      }
    }
    for (const record of visible) {
      const current = shown.current.get(record.id);
      if (current && current.version === record.version) continue;
      const dismissStored = () => toastManager.close(record.id);
      // Marked before it is shown: replacing an older version may report that one hidden.
      const entry = { version: record.version, dismiss: () => {} };
      shown.current.set(record.id, entry);
      entry.dismiss = showToast({
        body: record.title ?? record.description ?? "",
        type: record.type === "error" ? "error" : "info",
        ...autoHideOf(record),
        uniqueID: record.id,
        collisionBehavior: "overwrite",
        renderContent: ({ dismiss: dismissShown }) => (
          <ToastContent
            record={record}
            close={() => {
              if (shown.current.get(record.id) === entry)
                shown.current.delete(record.id);
              record.data?.onClose?.();
              dismissStored();
              dismissShown();
            }}
          />
        ),
        onHide: (reason) => {
          // Gone by itself or swiped away: it is over. Hidden because its thread was left: kept.
          if (shown.current.get(record.id) === entry) {
            shown.current.delete(record.id);
            if (reason === "manual") record.data?.onClose?.();
            toastManager.close(record.id);
          }
        },
      });
    }
  }, [all, activeThreadRef, showToast]);

  return null;
}

/** Shows the app's toasts. Mounted once, under the router (thread-scoped toasts read the route). */
export function ToastHost({ children }: { children?: ReactNode }) {
  return (
    <ToastViewport position="bottomEnd" maxVisible={4}>
      {children}
      <ToastSync />
    </ToastViewport>
  );
}
