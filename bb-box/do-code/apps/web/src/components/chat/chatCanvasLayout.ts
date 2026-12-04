/** Where the thread's context card, or the find bar, stands in the canvas: what the column clears. */
export type CanvasObstacle = {
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
} | null;

// do-code: the space kept between the reading column and the thread's floating context card.
export const DETAILS_CARD_CLEARANCE = 16;
// do-code: with the card beside it, the column narrows to this before it leaves the panel's
// centre line.
const CENTERED_MIN_CHAT_WIDTH = 600;

export function resolveChatCanvasLayout({
  container,
  padding = 48,
  maxChatWidth = 768,
  minChatWidth = 640,
  composerHeight = 0,
  detailsCard = null,
  findBar = null,
}: {
  container: { readonly width: number; readonly height: number };
  padding?: number;
  maxChatWidth?: number;
  minChatWidth?: number;
  composerHeight?: number;
  detailsCard?: CanvasObstacle;
  findBar?: CanvasObstacle;
}) {
  const centeredWidth = Math.max(
    0,
    Math.min(maxChatWidth, container.width - padding * 2),
  );
  const laneRight = detailsCard
    ? detailsCard.left - DETAILS_CARD_CLEARANCE
    : container.width - padding;
  // do-code: one axis for the thread. The column (and the composer under it) is centred on the
  // panel, as a new thread's composer is, and beside the context card it gets narrower rather
  // than moving, so the composer does not jump sideways when a thread's first message is
  // sent. Only where the panel is too narrow
  // for a readable centred column does it move left, and then just far enough to clear the
  // card. A column set to fill the panel (the wide and full chat widths) has no centre line to
  // keep: it takes all the room left of the card.
  const fillsPanel = maxChatWidth >= container.width - padding * 2;
  const clearOfCardWidth = Math.max(0, (laneRight - container.width / 2) * 2);
  const normalWidth = Math.max(
    0,
    Math.min(
      centeredWidth,
      laneRight - padding,
      detailsCard && !fillsPanel
        ? Math.max(
            clearOfCardWidth,
            Math.min(CENTERED_MIN_CHAT_WIDTH, minChatWidth),
          )
        : Number.POSITIVE_INFINITY,
    ),
  );
  const normalLeft = Math.max(
    padding,
    Math.min((container.width - normalWidth) / 2, laneRight - normalWidth),
  );
  // The lane is as wide as it may be and centred in what the insets leave, so a column
  // narrower than its maximum is held by an inset on each side.
  const narrowed = normalWidth < maxChatWidth;
  const chat = {
    left: normalLeft,
    width: normalWidth,
    insetStart: narrowed ? Math.max(0, normalLeft - padding) : 0,
    insetEnd: narrowed
      ? Math.max(0, container.width - normalLeft - normalWidth - padding)
      : Math.max(0, container.width - normalLeft * 2 - normalWidth),
  };
  return { chat };
}
