// do-code: this page (`@do-code/client/page`): who is signed in, and every store the web app reads
// for them, made once for the life of the page. See DESIGN.md, "The seam".
import { browserHost, createPage, type Page } from "@do-code/client/page";

let made: Page | undefined;

/** This page, made on first use. */
export function thisPage(): Page {
  made ??= createPage(browserHost(window.location.origin));
  return made;
}
