// do-code: the frame Do Code runs in, in bb box's shell (bb-box/docs/protocol/4-frames.md):
// `connect` tells the shell the app is ready and waits for its `init`, which says who is signed
// in, the workspace, and where the app starts. main.tsx connects before anything else is made;
// everything after reads the session here.
import { connect, type Session } from "@bb-box/app-kit/frontend";

let session: Session | undefined;

/** Connect to the shell, once. */
export async function connectFrame(): Promise<Session> {
  quietFrameElement();
  session ??= await connect();
  return session;
}

/**
 * The element a frame is in, `window.frameElement`, is null for a frame whose origin is not
 * its parent's, and Do Code's always is not. WebKit says so with a security error in the
 * console at every read, and Astryx's Dialog reads it to put focus back; so it is null here
 * without asking the browser.
 */
function quietFrameElement() {
  try {
    Object.defineProperty(window, "frameElement", { configurable: true, get: () => null });
  } catch {
    // Kept as the browser has it.
  }
}

/** The frame's session with the platform: only after `connectFrame` has resolved. */
export function frame(): Session {
  if (session === undefined)
    throw new Error("Do Code asked for its frame before connecting to it.");
  return session;
}

/** Whether the app is in its frame (connected to the shell): not in a component's own test. */
export function inFrame(): boolean {
  return session !== undefined;
}

/** For tests: the session a test's page talks through, in place of the shell's. */
export function setFrameForTests(next: Session): void {
  session = next;
}

/** How long a frame made to save a file is kept: its answer has begun the download by then. */
export const SAVE_FRAME_KEPT_MS = 60_000;

/**
 * Saves the file a link answers as a download (`Content-Disposition: attachment`), in the
 * frame. Not by a `blob:` address of its bytes: Firefox and WebKit load that as a frame, which
 * the shell refuses (it allows frames of its own server only). And not by following the link in
 * Do Code's own frame: WebKit does not take `download` from a page whose origin is not the
 * link's, so it begins to load the link in place of Do Code, cutting what the page was loading,
 * until the answer turns out to be a download. A hidden frame of its own loads it instead.
 */
export function saveByLink(url: string): void {
  const saver = document.createElement("iframe");
  saver.hidden = true;
  saver.setAttribute("aria-hidden", "true");
  saver.src = url;
  document.body.append(saver);
  setTimeout(() => saver.remove(), SAVE_FRAME_KEPT_MS);
}
