// do-code: this page (`@do-code/client/page`): who is signed in, and every store the web app reads
// for them, made once for the life of the frame. It reaches Do Code's backend through the
// platform, as the member the shell opened the frame for (frame.ts). See DESIGN.md, "The seam".
import { createPage, frameHost, type Page } from "@do-code/client/page";

import { frame } from "./frame";

let made: Page | undefined;

/** This page, made on first use. */
export function thisPage(): Page {
  made ??= createPage(frameHost(frame()));
  return made;
}
