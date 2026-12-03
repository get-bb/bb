import {
  clientNotificationDismissalSchema,
  clientNotificationSchema,
  PRESENCE_TOUCH_INTERVAL_MS,
  type ClientNotification,
  type DeliveryChannel,
} from "./contract.js";

export type ClientChannel = "web" | "desktop";

export function clientChannel(): ClientChannel | null {
  if ("bbDesktop" in window) return "desktop";
  if (
    "bb" in window &&
    typeof window.bb === "object" &&
    window.bb !== null &&
    "native" in window.bb
  )
    return null;
  return "web";
}

export function presenceChannel(): DeliveryChannel {
  return clientChannel() ?? "mobile";
}

const INPUT_EVENTS = ["keydown", "pointerdown", "touchstart"] as const;
const ATTENTION_EVENTS = ["focus", "pointermove", "wheel"] as const;

export function createPresenceReporter(
  touch: () => void,
  now: () => number = Date.now,
): () => void {
  let lastTouchAt = Number.NEGATIVE_INFINITY;
  function report(): void {
    if (document.visibilityState !== "visible") return;
    const at = now();
    if (at - lastTouchAt < PRESENCE_TOUCH_INTERVAL_MS) return;
    lastTouchAt = at;
    touch();
  }
  function reportIfFocused(): void {
    if (document.hasFocus()) report();
  }
  const options = { capture: true, passive: true } as const;
  for (const type of INPUT_EVENTS) {
    window.addEventListener(type, report, options);
  }
  for (const type of ATTENTION_EVENTS) {
    window.addEventListener(type, reportIfFocused, options);
  }
  document.addEventListener("visibilitychange", reportIfFocused);
  reportIfFocused();
  return () => {
    for (const type of INPUT_EVENTS) {
      window.removeEventListener(type, report, options);
    }
    for (const type of ATTENTION_EVENTS) {
      window.removeEventListener(type, reportIfFocused, options);
    }
    document.removeEventListener("visibilitychange", reportIfFocused);
  };
}

export function notificationPermission():
  | NotificationPermission
  | "unsupported" {
  return typeof Notification === "undefined" || !window.isSecureContext
    ? "unsupported"
    : Notification.permission;
}

const SEEN_LOCK_MS = 60_000;

function focusLockName(threadId: string): string {
  return `bb-notifications-focus-${threadId}`;
}

function seenLockName(id: string): string {
  return `bb-notifications-seen-${id}`;
}

export function createClientDelivery(
  navigate: (threadId: string) => void,
  currentThreadId: () => string | null = () => null,
) {
  const active = new Map<Notification, string>();
  let disposed = false;
  let focusLock: { threadId: string; release: () => void } | null = null;

  function focusedThreadHere(): string | null {
    const threadId = currentThreadId();
    return threadId !== null &&
      document.visibilityState === "visible" &&
      document.hasFocus()
      ? threadId
      : null;
  }

  function syncFocus(): void {
    const threadId = disposed ? null : focusedThreadHere();
    if (focusLock?.threadId === threadId) return;
    focusLock?.release();
    focusLock = null;
    if (threadId === null || !navigator.locks) return;
    let release = (): void => undefined;
    const held = new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    });
    focusLock = { threadId, release };
    void navigator.locks
      .request(focusLockName(threadId), { mode: "shared" }, () => held)
      .catch(() => undefined);
  }

  async function heldLockNames(): Promise<Set<string | undefined>> {
    if (!navigator.locks) return new Set();
    const { held = [] } = await navigator.locks.query();
    return new Set(held.map((lock) => lock.name));
  }

  window.addEventListener("focus", syncFocus);
  window.addEventListener("blur", syncFocus);
  document.addEventListener("visibilitychange", syncFocus);
  syncFocus();

  function closeThread(key: string, keep: Notification | null = null): void {
    for (const [notification, notificationKey] of active) {
      if (notificationKey !== key || notification === keep) continue;
      notification.close();
      active.delete(notification);
    }
  }

  function display(message: ClientNotification): void {
    if (disposed || notificationPermission() !== "granted") return;
    const isMacDesktop =
      "bbDesktop" in window &&
      typeof window.bbDesktop === "object" &&
      window.bbDesktop !== null &&
      "platform" in window.bbDesktop &&
      window.bbDesktop.platform === "macos";
    const key = message.threadId ?? message.id;
    const notification = new Notification(message.title, {
      body: message.body,
      ...(isMacDesktop
        ? {}
        : { icon: new URL("/icon-192.png", window.location.origin).href }),
      tag: `bb-${message.id}`,
    });
    active.set(notification, key);
    notification.onshow = () => closeThread(key, notification);
    notification.onclose = () => active.delete(notification);
    notification.onclick = () => {
      if (disposed) return;
      window.focus();
      if (
        "bbDesktop" in window &&
        typeof window.bbDesktop === "object" &&
        window.bbDesktop !== null &&
        "focusWindow" in window.bbDesktop &&
        typeof window.bbDesktop.focusWindow === "function"
      ) {
        window.bbDesktop.focusWindow();
      }
      if (message.threadId !== null) navigate(message.threadId);
      notification.close();
      active.delete(notification);
    };
  }

  async function deliver(payload: unknown, enabled: boolean): Promise<void> {
    const parsed = clientNotificationSchema.safeParse(payload);
    const channel = clientChannel();
    if (
      !enabled ||
      disposed ||
      channel === null ||
      !parsed.success ||
      !parsed.data.channels.includes(channel) ||
      notificationPermission() !== "granted"
    )
      return;
    const message = parsed.data;
    const claim = async () => {
      if (disposed) return;
      const key = `bb.push-notifications.seen.${channel}`;
      let ids: string[] = [];
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
        ids = Array.isArray(stored)
          ? stored.filter((id): id is string => typeof id === "string")
          : [];
        if (ids.includes(message.id)) return;
      } catch {
        ids = [];
      }
      syncFocus();
      const held = await heldLockNames();
      if (disposed || held.has(seenLockName(message.id))) return;
      void navigator.locks
        ?.request(
          seenLockName(message.id),
          () => new Promise((resolve) => setTimeout(resolve, SEEN_LOCK_MS)),
        )
        .catch(() => undefined);
      const focused =
        message.threadId !== null &&
        (message.threadId === focusedThreadHere() ||
          held.has(focusLockName(message.threadId)));
      if (!focused) display(message);
      try {
        localStorage.setItem(
          key,
          JSON.stringify([...ids.slice(-99), message.id]),
        );
      } catch {
        return;
      }
    };
    if (navigator.locks)
      await navigator.locks.request(`bb-notifications-${channel}`, claim);
    else await claim();
  }

  function dismiss(payload: unknown): void {
    const parsed = clientNotificationDismissalSchema.safeParse(payload);
    if (!parsed.success) return;
    closeThread(parsed.data.threadId);
  }

  return {
    deliver,
    dismiss,
    syncFocus,
    dispose() {
      disposed = true;
      window.removeEventListener("focus", syncFocus);
      window.removeEventListener("blur", syncFocus);
      document.removeEventListener("visibilitychange", syncFocus);
      syncFocus();
      for (const notification of active.keys()) notification.close();
      active.clear();
    },
  };
}
