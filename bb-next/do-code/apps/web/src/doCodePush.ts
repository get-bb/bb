// do-code: push notifications on this device. A browser, or the app on a phone's home
// screen, in which they are turned on is told by the server when a thread of its person's
// finishes, fails, or waits on them, with the app closed too. The browser's service worker
// (public/sw.js) shows what arrives. Turning them on is a person's own act in one browser:
// it asks the browser's permission, subscribes with the deployment's public key, and gives
// the server the subscription. Nothing is registered or asked for until then.
import { api } from "./components/docode/api";
import { pushRemembered as remembered, rememberPush as remember } from "./doCodePushFlag";
import { thisPage } from "./page";

/**
 * How notifications stand in this browser. `needs-install`: an iPhone or iPad, where only
 * the app on the Home Screen can have them. `blocked`: the person refused the permission.
 */
export type PushState = "unsupported" | "needs-install" | "blocked" | "off" | "on";

export const SERVICE_WORKER_URL = "/sw.js";
/** What the service worker tells an open page when a notification is tapped. */
export const OPEN_THREAD_MESSAGE = "do-code-open-thread";
/** How a page opened by a tap was told which thread by earlier service workers: `/#do-code-thread=<id>`. */
export const OPEN_THREAD_HASH = "#do-code-thread=";

type Surroundings = {
  readonly serviceWorker: boolean;
  readonly pushManager: boolean;
  readonly notification: boolean;
  readonly secure: boolean;
  readonly userAgent: string;
  readonly touchPoints: number;
  readonly standalone: boolean;
};

const surroundings = (): Surroundings => ({
  serviceWorker: "serviceWorker" in navigator,
  pushManager: "PushManager" in window,
  notification: typeof Notification !== "undefined",
  secure: window.isSecureContext,
  userAgent: navigator.userAgent,
  touchPoints: navigator.maxTouchPoints ?? 0,
  standalone:
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (navigator as { standalone?: boolean }).standalone === true,
});

/**
 * Whether this browser can have push notifications at all. Safari on an iPhone or iPad has
 * them only for an app added to the Home Screen (an iPad says it is a Mac, with a touch
 * screen), so there the answer is to install it first.
 */
export function pushSupport(
  at: Surroundings = surroundings(),
): "ok" | "needs-install" | "unsupported" {
  if (at.serviceWorker && at.pushManager && at.notification && at.secure) return "ok";
  const apple =
    /iPhone|iPad|iPod/.test(at.userAgent) || (/Macintosh/.test(at.userAgent) && at.touchPoints > 1);
  return apple && !at.standalone ? "needs-install" : "unsupported";
}

/** The deployment's public key as a browser takes it: the bytes of its base64url text. */
export function keyBytes(publicKey: string): Uint8Array<ArrayBuffer> {
  const binary = atob(publicKey.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function subscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** How notifications stand in this browser now. */
export async function pushState(): Promise<PushState> {
  const support = pushSupport();
  if (support !== "ok") return support;
  if (Notification.permission === "denied") return "blocked";
  try {
    return (await subscription()) !== null && remembered() ? "on" : "off";
  } catch {
    return "off";
  }
}

/**
 * Turn notifications on in this browser. Called from a click: a browser asks its person for
 * the permission only then. Answers how they stand afterwards.
 */
export async function turnPushOn(): Promise<PushState> {
  const support = pushSupport();
  if (support !== "ok") return support;
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "blocked" : "off";
  await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: "/" });
  const registration = await navigator.serviceWorker.ready;
  const { publicKey } = await api.get<{ publicKey: string }>("/push/key");
  const wanted = keyBytes(publicKey);
  let existing = await registration.pushManager.getSubscription();
  // A subscription made for another deployment's key cannot be used for this one.
  if (existing !== null && !sameKey(existing.options?.applicationServerKey ?? null, wanted)) {
    await existing.unsubscribe();
    existing = null;
  }
  const made =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: wanted,
    }));
  await api.post("/push/devices", { subscription: made.toJSON() });
  remember(true);
  // The tab says at once that it is in front (its reporter says so again on a focus), so
  // that the server does not announce to this device what its person is looking at. The
  // page asks again whether they have a device (it had been told they had none).
  thisPage().devicesChanged();
  window.dispatchEvent(new Event("focus"));
  return "on";
}

function sameKey(have: ArrayBuffer | null, wanted: Uint8Array): boolean {
  if (have === null) return false;
  const bytes = new Uint8Array(have);
  return bytes.length === wanted.length && bytes.every((byte, index) => byte === wanted[index]);
}

/** Turn notifications off in this browser, and have the server forget it. */
export async function turnPushOff(): Promise<PushState> {
  remember(false);
  if (pushSupport() !== "ok") return pushState();
  const current = await subscription().catch(() => null);
  if (current !== null) {
    await api.post("/push/devices/forget", { endpoint: current.endpoint }).catch(() => undefined);
    await current.unsubscribe().catch(() => undefined);
  }
  return pushState();
}

/** Ask the server to send this browser a notification that says they work. */
export async function sendPushTest(): Promise<boolean> {
  const current = await subscription();
  if (current === null) return false;
  return (await api.post<{ sent: boolean }>("/push/test", { endpoint: current.endpoint })).sent;
}

/**
 * At the app's start, in a browser where notifications are on: give the server the
 * subscription again. It costs one request and puts right a server that has forgotten the
 * browser, and a browser someone else has signed in to since. A browser that has dropped its
 * subscription is no longer on.
 */
export async function syncPush(): Promise<void> {
  if (!remembered() || pushSupport() !== "ok") return;
  try {
    const current = await subscription();
    if (current === null || Notification.permission !== "granted") {
      remember(false);
      return;
    }
    await api.post("/push/devices", { subscription: current.toJSON() });
  } catch {
    // Offline, or signed out: the next start tries again.
  }
}

/**
 * Before signing out: the server forgets this browser, so that a thread of the person who
 * left is not announced on a screen they are no longer signed in to. The browser's own
 * subscription is kept, and whoever signs in next turns notifications on for themselves.
 */
export async function forgetPushOnSignOut(): Promise<void> {
  if (!remembered()) return;
  remember(false);
  try {
    const current = await subscription();
    if (current !== null) await api.post("/push/devices/forget", { endpoint: current.endpoint });
  } catch {
    // Signing out goes on regardless.
  }
}

/** The thread a tap on a notification asked this page to open, read from its address once. */
export function threadFromHash(hash: string): string | null {
  if (!hash.startsWith(OPEN_THREAD_HASH)) return null;
  const threadId = hash.slice(OPEN_THREAD_HASH.length);
  return /^[\w-]{1,100}$/.test(threadId) ? threadId : null;
}
