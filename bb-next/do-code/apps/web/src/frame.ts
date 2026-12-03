// do-code: the frame Do Code runs in, in bb next's shell (bb-next/docs/protocol/4-frames.md):
// `connect` tells the shell the app is ready and waits for its `init`, which says who is signed
// in, the workspace, and where the app starts. main.tsx connects before anything else is made;
// everything after reads the session here.
import { connect, type Session } from "@bb-next/app-kit/frontend";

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
