// do-code: the frame Do Code runs in, in bb next's shell (bb-next/docs/protocol/4-frames.md):
// `connect` tells the shell the app is ready and waits for its `init`, which says who is signed
// in, the workspace, and where the app starts. main.tsx connects before anything else is made;
// everything after reads the session here.
import { connect, type Session } from "@bb-next/app-kit/frontend";

let session: Session | undefined;

/** Connect to the shell, once. */
export async function connectFrame(): Promise<Session> {
  session ??= await connect();
  return session;
}

/** The frame's session with the platform: only after `connectFrame` has resolved. */
export function frame(): Session {
  if (session === undefined) throw new Error("Do Code asked for its frame before connecting to it.");
  return session;
}

/** For tests: the session a test's page talks through, in place of the shell's. */
export function setFrameForTests(next: Session): void {
  session = next;
}
