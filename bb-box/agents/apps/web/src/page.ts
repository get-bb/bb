// agents: this page (`@bb-box/agents-client/page`): who is signed in, and every store the web app reads
// for them, made once for the life of the frame. It reaches Agents' backend through the
// platform, as the member the shell opened the frame for (frame.ts). See DESIGN.md, "The seam".
import { createPage, frameHost, type Page } from "@bb-box/agents-client/page";

import { frame } from "./frame";

let made: Page | undefined;

/** This page, made on first use. */
export function thisPage(): Page {
  made ??= createPage(frameHost(frame()));
  return made;
}
