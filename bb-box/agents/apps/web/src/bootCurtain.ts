// agents: the page's picture of itself loading (index.html's #boot-shell, the layout the app will
// have, with bones for its content) is kept over the app once the app has mounted, until what a
// person came for is in: the threads list, live, and on a thread's address that thread's
// messages (BootCurtain in AppRoot). Without it, a load drew the app in pieces after the
// picture: an empty sidebar ("Archived 0"), then the list, then the header, then the new
// thread's composer ("Ask anything") under no messages, then the thread. Lifted after
// `LONGEST_MS` whatever has come, so that a thread that never answers is not hidden for good.

/** The longest the picture stays over the mounted app. */
export const LONGEST_MS = 4000;

let held: HTMLElement | null = null;

/**
 * Takes the picture out of #root (React replaces #root's children as it mounts) and keeps it
 * over the page.
 */
export function holdBootCurtain(): void {
  const shell = document.getElementById("boot-shell");
  if (shell === null) return;
  shell.dataset.curtain = "";
  document.body.append(shell);
  held = shell;
  setTimeout(liftBootCurtain, LONGEST_MS);
}

/** Takes the picture away, once the app under it shows what it was a picture of. */
export function liftBootCurtain(): void {
  held?.remove();
  held = null;
}

/** Whether the picture is still over the app. */
export function bootCurtainHeld(): boolean {
  return held !== null;
}
