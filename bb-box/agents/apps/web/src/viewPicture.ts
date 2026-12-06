// agents: a picture of the main view, kept over it while the next thread's view is made. Going
// from a new thread (or a draft) to a thread makes the thread's view anew, and its message list
// is clear until it has measured its rows and found its end (LegendList shows nothing until
// then: a few frames, more on a slow computer). Without the picture, a person saw the new
// thread's header over an empty view between the two. The picture is a still copy of the view
// that was there (as index.html's picture of the page loading is, bootCurtain.ts): it is put in
// place as that view leaves, and taken away once the thread's list shows (MessagesTimeline's
// `onLoad`), after `LONGEST_MS` whatever has come.
//
// Switching from one thread to another needs none: the same view stays and draws the next
// thread (ThreadRouteView).

/** The longest the picture stays. */
export const LONGEST_MS = 600;

let held: {
  picture: HTMLElement;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

/**
 * Puts a still copy of `view` in its place, over whatever replaces it, until
 * `liftViewPicture`. Called as the view leaves, before it is taken out of the page.
 */
export function holdViewPicture(view: HTMLElement): void {
  liftViewPicture();
  const box = view.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return;
  const picture = view.cloneNode(true) as HTMLElement;
  // A picture: nothing in it is a thing to reach, to read out or to find by its id.
  for (const element of [picture, ...picture.querySelectorAll("[id]")])
    element.removeAttribute("id");
  picture.setAttribute("aria-hidden", "true");
  picture.inert = true;
  picture.dataset.viewPicture = "";
  Object.assign(picture.style, {
    position: "fixed",
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    margin: "0",
    zIndex: "40",
  });
  view.after(picture);
  // Where it is drawn, as a fixed box can be placed by an ancestor's transform: moved onto the
  // view's place.
  const placed = picture.getBoundingClientRect();
  picture.style.left = `${2 * box.left - placed.left}px`;
  picture.style.top = `${2 * box.top - placed.top}px`;
  // What was scrolled stays where it was.
  const from = [view, ...view.querySelectorAll("*")];
  const to = [picture, ...picture.querySelectorAll("*")];
  from.forEach((element, index) => {
    const copy = to[index];
    if (copy === undefined) return;
    if (element.scrollTop !== 0) copy.scrollTop = element.scrollTop;
    if (element.scrollLeft !== 0) copy.scrollLeft = element.scrollLeft;
  });
  held = { picture, timer: setTimeout(liftViewPicture, LONGEST_MS) };
}

/**
 * Takes the picture away, once the view under it is drawn: on the next frame, so that the frame
 * that draws the view is painted under the picture and the person sees one step.
 */
export function liftViewPicture(): void {
  const lifting = held;
  if (lifting === null) return;
  held = null;
  clearTimeout(lifting.timer);
  requestAnimationFrame(() => lifting.picture.remove());
}

/** Takes the picture away now, before the next frame is painted: nothing it stood for is coming. */
export function dropViewPicture(): void {
  const dropping = held;
  if (dropping === null) return;
  held = null;
  clearTimeout(dropping.timer);
  dropping.picture.remove();
}
