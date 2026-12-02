// do-code: the platform rail's Search (`/search`) opens the inbox's own search field
// (SidebarThreadHeader). Asked
// before the inbox is drawn (from Settings, say), it opens once the inbox has come, two frames
// on: the session drawn beside it puts its composer in focus a frame after it is drawn, and the
// field, which closes when it loses focus while empty, would close at once.
const openers = new Set<() => void>();
let asked = false;

export function openInboxSearch(): void {
  if (openers.size === 0) {
    asked = true;
    return;
  }
  for (const open of openers) open();
}

/** For the inbox's header: `open` is called whenever Search is chosen. */
export function listenForInboxSearch(open: () => void): () => void {
  openers.add(open);
  let frame = 0;
  if (asked) {
    asked = false;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(open);
    });
  }
  return () => {
    cancelAnimationFrame(frame);
    openers.delete(open);
  };
}
