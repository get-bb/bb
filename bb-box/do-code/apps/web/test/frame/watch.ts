// What the frame tests watch in a browser (inbox.test.ts, join-suite.ts): every request, with its
// whole address and the document it came from, and every read of the browser's storage in any
// document of the app's frame, however often it is loaded again.
import type { BrowserContext, Frame, Page, Request } from "playwright-core";

/** A request a page made: its whole address, what it is for, and the document it came from. */
export type Asked = {
  url: string;
  type: string;
  frame: string;
  method: string;
};

/**
 * The requests to another host than the platform's that the app's frame may make, each by name
 * and why. Nothing else may leave the platform.
 */
export const ALLOWED_ELSEWHERE: ReadonlyArray<{
  name: string;
  allows: (asked: Asked) => boolean;
}> = [
  {
    // Decided by the owner (port/join-fixes.md, "Decided by the owner"): as in Do Code today,
    // until an app can declare what its frame may load.
    name: "pictures, video and link icons in a message, from wherever its writer says",
    allows: (asked) =>
      isAppFrame(asked.frame) &&
      (asked.type === "image" || asked.type === "media"),
  },
];

const isAppFrame = (url: string) => {
  try {
    return new URL(url).pathname.startsWith("/apps/do-code/");
  } catch {
    return false;
  }
};

/** Every request of `page`, and which are on their way. */
export function watchRequests(page: Page) {
  const asked: Asked[] = [];
  /**
   * On their way, but for those that stay open by design: an event stream (the platform's
   * `events`), and a held wait of the shell's own (`/shell/...?wait=`: the list of apps, the
   * members), which is answered only when its list changes or after 25 seconds, and is asked
   * again at once while the tab is shown (docs/protocol/4-frames.md, "The shell and the
   * platform").
   */
  const open = new Set<Request>();
  /** The event streams open, said when a wait fails: a browser keeps few connections a host. */
  const streams = new Set<Request>();
  /** The shell's held waits on their way, said when a wait fails, for the same reason. */
  const waits = new Set<Request>();
  const isHeldWait = (url: URL) =>
    url.pathname.startsWith("/shell/") && url.searchParams.has("wait");
  let last = Date.now();
  const frameOf = (request: Request) => {
    try {
      return request.frame().url();
    } catch {
      return "";
    }
  };
  /** When each request left, for a wait that fails. */
  const sent = new Map<Request, number>();
  // Answered: what Firefox and WebKit report when a page is left is a request with no answer
  // yet. (Chromium sometimes never says that a small answer's body ended: two `unsubscribe`s
  // answered 200 with `content-length: 2` were never finished in a run.)
  page.on("response", (response) => {
    open.delete(response.request());
    waits.delete(response.request());
  });
  page.on("request", (request) => {
    sent.set(request, Date.now());
    asked.push({
      url: request.url(),
      type: request.resourceType(),
      frame: frameOf(request),
      method: request.method(),
    });
    const url = new URL(request.url());
    if (url.pathname.endsWith("/events")) streams.add(request);
    else if (isHeldWait(url)) waits.add(request);
    else open.add(request);
    last = Date.now();
  });
  const done = (request: Request) => {
    open.delete(request);
    streams.delete(request);
    waits.delete(request);
    last = Date.now();
  };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  const onTheirWay = () =>
    `${[...open]
      .map((one) => {
        let frame = "no frame";
        try {
          const of = one.frame();
          frame = `${of.isDetached() ? "detached " : ""}frame ${of.url()}`;
        } catch {}
        const age = Math.round((Date.now() - (sent.get(one) ?? 0)) / 1000);
        return `${one.method()} ${one.url()} (${age} s ago, ${frame})`;
      })
      .join(", ")}; event streams open: ${streams.size}; ` +
    `the shell's held waits open: ${waits.size}${
      waits.size === 0
        ? ""
        : ` (${[...waits].map((one) => new URL(one.url()).pathname).join(", ")})`
    }`;
  return {
    asked,
    /**
     * Wait until nothing the page asked for waits for its answer, and it has asked for nothing
     * for a second: a document left in the middle of a fetch reports it as an error in Firefox
     * and WebKit, which is the test's doing. Throws if that does not come within `timeoutMs`.
     */
    async quiet(timeoutMs = 60_000, settleMs = 1_000) {
      const until = Date.now() + timeoutMs;
      while (open.size > 0 || Date.now() - last < settleMs) {
        if (Date.now() > until)
          throw new Error(`Still on their way: ${onTheirWay()}`);
        await page.waitForTimeout(200);
      }
    },
    /** What the page asked for that has no answer yet, each with its age, for a wait that fails. */
    onTheirWay: () => onTheirWay(),
    /** The requests that left the platform without a name that allows them. */
    elsewhere(platformUrl: string) {
      const platform = new URL(platformUrl).host;
      return asked.filter((one) => {
        const url = new URL(one.url);
        if (url.protocol === "data:" || url.protocol === "blob:") return false;
        if (url.host === platform) return false;
        return !ALLOWED_ELSEWHERE.some((allowed) => allowed.allows(one));
      });
    },
    /** The paths of requests to the platform, for addresses the app no longer has. */
    paths: () => asked.map((one) => new URL(one.url).pathname),
    /** How many posts went to a path that begins so (a preflight is not one). */
    posts: (prefix: string) =>
      asked.filter(
        (one) =>
          one.method === "POST" && new URL(one.url).pathname.startsWith(prefix),
      ).length,
  };
}

/**
 * What the browser's storage gave the app, in every document of its frame, told to the test as
 * it happens, so a document that is gone (a reload, a new address) cannot lose a word of it.
 *
 * - `given`: a storage the browser handed over: what the frame must never have (its origin is
 *   opaque, so the browser refuses; Do Code keeps what it keeps in `frameStorage`, in memory).
 * - `refused`: a reach for it the browser refused. Not the app's own code: zustand's `persist`
 *   (5.1) makes its default `window.localStorage` storage even when it is given another, once
 *   for each store, and TanStack Router looks for `sessionStorage` once as it loads. Listed, not
 *   failed.
 * - `unwatched`: a storage this browser's documents could not be watched for, which fails.
 * - `documents`: the documents of the app's frame that were watched, by address.
 */
export async function watchStorage(context: BrowserContext) {
  const seen = {
    given: [] as string[],
    refused: [] as string[],
    unwatched: [] as string[],
    documents: [] as string[],
  };
  await context.exposeBinding(
    "__doCodeStorage",
    ({ frame }: { frame: Frame }, kind: keyof typeof seen, what: string) => {
      if (!isAppFrame(frame.url())) return;
      const where = new URL(frame.url()).pathname;
      seen[kind].push(kind === "documents" ? where : `${what} in ${where}`);
    },
  );
  await context.addInitScript(() => {
    const tell = (kind: string, what: string) =>
      (
        globalThis as { __doCodeStorage?: (kind: string, what: string) => void }
      ).__doCodeStorage?.(kind, what);
    tell("documents", "");
    for (const name of [
      "localStorage",
      "sessionStorage",
      "indexedDB",
    ] as const) {
      // Where the browser defines it: the window itself, or one of its prototypes.
      let owner: object | null = globalThis;
      while (
        owner !== null &&
        Object.getOwnPropertyDescriptor(owner, name) === undefined
      )
        owner = Object.getPrototypeOf(owner) as object | null;
      const described =
        owner === null
          ? undefined
          : Object.getOwnPropertyDescriptor(owner, name);
      if (described?.get === undefined) {
        tell("unwatched", name);
        continue;
      }
      const get = described.get;
      try {
        Object.defineProperty(window, name, {
          configurable: true,
          get() {
            let storage: unknown;
            try {
              storage = get.call(this);
            } catch (error) {
              tell("refused", name);
              throw error;
            }
            tell("given", name);
            return storage;
          },
        });
      } catch {
        tell("unwatched", name);
      }
    }
  });
  return seen;
}

/**
 * The operations the app's page asked for that the backend does not serve here: refused in the
 * page, with no request to see (`frameHost`, `__doCodeNotServed`). A control that asks for one
 * should not have been drawn. Each with the address of the document that asked.
 */
export async function watchNotServed(context: BrowserContext) {
  const asked: { op: string; from: string }[] = [];
  await context.exposeBinding("__doCodeNotServed", (source, op: string) => {
    asked.push({ op, from: source.frame.url() });
  });
  return asked;
}
