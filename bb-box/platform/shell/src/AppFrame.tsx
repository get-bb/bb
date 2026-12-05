/**
 * One app's frontend in a frame, and the messages of docs/protocol/4-frames.md.
 *
 * The frame is sandboxed twice: by the header on every file under /apps/ and by the `sandbox`
 * attribute here, so whatever it loads (an SVG, any file of the app) has an opaque origin.
 *
 * Nothing is posted to the frame's window. Its document says `ready` once and hands over a
 * MessagePort; `init` and every token go over that port, which belongs to that document and
 * dies with it. A second `ready`, or the frame loading a second document, means something else
 * is in the frame now: it is rebuilt at the app's own address and starts over.
 */
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { allowAttribute, frameSandbox } from "../../src/frame.ts";
import { isPlainPath } from "../../src/plain.ts";
import {
  api,
  CallFailed,
  type AppInfo,
  type FrameToken,
  type Me,
} from "./api.ts";

/** The wait before asking again for a token the platform could not give: 1 s, doubling to 30 s. */
const retryMs = (attempt: number) => Math.min(1000 * 2 ** attempt, 30_000);

/** A token this close to expiring is not handed on in `init`: a new one is asked for. */
const freshSeconds = 60;

/** The first token of one build of the frame, asked for while the frame loads. */
interface FirstToken {
  readonly build: number;
  /** The token; undefined once signed out, or when the platform said no for good. */
  readonly token: Promise<FrameToken | undefined>;
}

/**
 * An app's own address (`/<path>?<query>#<fragment>`) as the shell keeps it, in plain form, or
 * undefined if it is not one: it must start with one `/`, stays inside the app's `/a/<app-id>`
 * (`/../x` is `/x`), and its path must follow the rule every request does (plain.ts), so that
 * the address loads again as it is. A bare `?` or `#` is kept.
 */
export const appAddress = (text: unknown) => {
  if (
    typeof text !== "string" ||
    !text.startsWith("/") ||
    text.startsWith("//")
  )
    return undefined;
  if (
    text.length > 2048 ||
    [...text].some((c) => c === "\\" || c.charCodeAt(0) < 0x20)
  ) {
    return undefined;
  }
  const url = new URL(text, "http://app");
  if (url.origin !== "http://app" || !isPlainPath(`/a/app${url.pathname}`))
    return undefined;
  return url.href.slice(url.origin.length);
};

const darkQuery = "(prefers-color-scheme: dark)";
/**
 * Light or dark, as the shell draws itself now (it follows the system): what a frame is told in
 * `init` and with `theme` each time it changes, so the app's page draws the same.
 */
const useShellTheme = () =>
  useSyncExternalStore(
    (changed) => {
      const query = matchMedia(darkQuery);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => (matchMedia(darkQuery).matches ? "dark" : "light"),
  );

/** How long the shell waits for a frame to say it has seen `signed-out` before replacing it. */
const signedOutWaitMs = 1000;

/** Each open frame's way of being told the person is signed out. */
const frames = new Set<() => Promise<void>>();

/** Tells every open frame the person is signed out, and waits (a second at most) until each has seen it. */
export const tellFramesSignedOut = () =>
  Promise.all([...frames].map((tell) => tell())).then(() => undefined);

export function AppFrame({
  app,
  appsVersion,
  me,
  path,
  leaving = false,
  holding = false,
  onLoaded,
  onNavigate,
  onOpen,
  onSearch,
  onSignedOut,
}: {
  /**
   * The frame of the app shown before, kept beneath the next app's until that one's page has
   * loaded, so that the sheet does not go blank between them: it is not seen once the next page
   * paints over it, cannot be used, and nothing it says or asks counts.
   */
  leaving?: boolean;
  /** A leaving frame is beneath this one: it, not "Opening", is what shows until this one paints. */
  holding?: boolean;
  /** Told when this frame's page has loaded. */
  onLoaded?: () => void;
  onSearch: () => void;
  app: AppInfo;
  /** The version of the workspace's list of apps: when it changes, the frame is told `apis`. */
  appsVersion: string | undefined;
  me: Me;
  path: string;
  /** Changes the shell's address (pushing, or replacing), as the shell's own navigation does. */
  onNavigate: (address: string, replace?: boolean) => void;
  /** Opens an app (this one or another) at its own address; false if the workspace has no such app. */
  onOpen: (appId: string, address: string) => boolean;
  onSignedOut: () => void;
}) {
  // Each build of the frame: where it starts, and a number that makes React make a new one.
  const [build, setBuild] = useState(() => ({ n: 0, path }));
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | undefined>(undefined);
  const lastPath = useRef(path);
  const loads = useRef(0);
  /** Called when the frame says it has seen `signed-out`. */
  const seen = useRef<(() => void) | undefined>(undefined);
  const first = useRef<FirstToken | undefined>(undefined);
  /**
   * The frame element a rebuild replaces, until React has put the new one in its place: what it
   * says or loads meanwhile (another document that took the frame, say) counts for nothing.
   */
  const retired = useRef<HTMLIFrameElement | null>(null);
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  const isLeaving = useRef(leaving);
  isLeaving.current = leaving;
  const loaded = useRef(onLoaded);
  loaded.current = onLoaded;
  const open = useRef(onOpen);
  open.current = onOpen;
  const theme = useShellTheme();
  const themeNow = useRef(theme);
  themeNow.current = theme;
  // What the sheet shows over the frame, and nothing else reads: until the build's page has
  // loaded, a word that it is opening; while its first token cannot be had, that the platform
  // cannot be reached.
  const [loadedBuild, setLoadedBuild] = useState(-1);
  const [waiting, setWaiting] = useState(false);

  /** Tells the frame first, so the app knows before the shell replaces it. */
  const tellSignedOut = useCallback(async () => {
    const to = port.current;
    if (to === undefined) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, signedOutWaitMs);
      seen.current = () => {
        clearTimeout(timer);
        resolve();
      };
      to.postMessage({ bb: 1, type: "signed-out" });
    });
  }, []);

  useEffect(() => {
    frames.add(tellSignedOut);
    return () => void frames.delete(tellSignedOut);
  }, [tellSignedOut]);

  const rebuild = useCallback(() => {
    retired.current = frame.current;
    port.current?.close();
    port.current = undefined;
    loads.current = 0;
    lastPath.current = "/";
    onNavigate(`/a/${app.id}/`, true);
    setBuild((current) => ({ n: current.n + 1, path: "/" }));
  }, [app.id, onNavigate]);

  /**
   * A token, or why there is none: signed out, the platform could not be reached (it is down or
   * restarting), or it said no for good.
   */
  const token = useCallback(async () => {
    try {
      return await api.frameToken(app.id);
    } catch (failure) {
      if (failure instanceof CallFailed && failure.status === 401) {
        await tellSignedOut();
        signedOut.current();
        return "signed-out" as const;
      }
      if (failure instanceof CallFailed && failure.status < 500)
        return "refused" as const;
      return "unavailable" as const;
    }
  }, [app.id, tellSignedOut]);

  /**
   * A token, asked again with a growing delay while the platform cannot give one, until `wanted`
   * says it is no longer needed. Undefined once signed out, refused, or not wanted. `onWait` is
   * told each time it waits to ask again.
   */
  const tokenWhile = useCallback(
    async (wanted: () => boolean, onWait?: () => void) => {
      for (let attempt = 0; ; attempt++) {
        const issued = await token();
        if (!wanted() || issued === "signed-out" || issued === "refused")
          return undefined;
        if (issued !== "unavailable") return { issued, attempts: attempt + 1 };
        onWait?.();
        await new Promise((resolve) => setTimeout(resolve, retryMs(attempt)));
        if (!wanted()) return undefined;
      }
    },
    [token],
  );

  // The first token is asked for as the frame loads, not after `ready`. If the platform cannot
  // give one, the frame's own page may not have loaded either (the platform is down): it is asked
  // again with a growing delay, and once the platform answers, a frame that has not said `ready`
  // is loaded again. A frame that has said `ready` gets `init` then.
  useEffect(() => {
    let wanted = true;
    const n = build.n;
    const asked = tokenWhile(
      () => wanted,
      () => setWaiting(true),
    );
    first.current = { build: n, token: asked.then((result) => result?.issued) };
    void asked.then((result) => {
      if (wanted) setWaiting(false);
      if (
        wanted &&
        result !== undefined &&
        result.attempts > 1 &&
        port.current === undefined
      ) {
        retired.current = frame.current;
        loads.current = 0;
        setBuild((current) =>
          current.n === n ? { n: n + 1, path: current.path } : current,
        );
      }
    });
    return () => {
      wanted = false;
    };
  }, [build.n, tokenWhile]);

  // The frame is gone: nothing more is handed to its port.
  useEffect(
    () => () => {
      port.current?.close();
      port.current = undefined;
    },
    [],
  );

  useEffect(() => {
    const onPortMessage = async (event: MessageEvent) => {
      const message = event.data;
      const to = event.target as MessagePort;
      if (typeof message !== "object" || message === null || message.bb !== 1)
        return;
      if (message.type === "signed-out-seen") {
        seen.current?.();
      } else if (isLeaving.current) {
        // A frame on its way out is not answered and moves nothing.
        return;
      } else if (message.type === "search" && to === port.current) {
        onSearch();
      } else if (message.type === "token") {
        // Always answered, so that a frame never waits for good: a token, signed-out (sent
        // above), or unavailable (the platform is down or restarting; ask again later).
        const issued = await token();
        if (to !== port.current || issued === "signed-out") return;
        to.postMessage(
          typeof issued === "string"
            ? { bb: 1, type: "token-unavailable" }
            : {
                bb: 1,
                type: "token",
                token: issued.token,
                expiresAt: issued.expiresAt,
              },
        );
      } else if (
        message.type === "navigate" &&
        appAddress(message.path) !== undefined
      ) {
        const address = appAddress(message.path)!;
        lastPath.current = address;
        onNavigate(`/a/${app.id}${address}`, message.replace === true);
      } else if (
        message.type === "title" &&
        typeof message.title === "string"
      ) {
        document.title = message.title;
      } else if (message.type === "open") {
        // Another app (or this one) at its own address, in the shell's history as a click on the
        // rail would be. Always answered, so the frame knows whether it happened.
        const address = appAddress(message.path);
        const refusal =
          typeof message.app !== "string" || address === undefined
            ? {
                name: "InvalidInput",
                message: "That is not an app and an address in it.",
              }
            : open.current(message.app, address)
              ? undefined
              : {
                  name: "NotFound",
                  message: `There is no app called ${message.app} here.`,
                };
        to.postMessage({
          bb: 1,
          type: "open",
          ask: message.ask,
          ...(refusal && { refusal }),
        });
      }
    };

    const onMessage = async (event: MessageEvent) => {
      const current = frame.current;
      if (current === null || current === retired.current) return;
      if (isLeaving.current) return;
      if (event.source !== current.contentWindow) return;
      const message = event.data;
      if (typeof message !== "object" || message === null || message.bb !== 1)
        return;
      if (message.type !== "ready") return;
      const given = event.ports[0];
      if (port.current !== undefined || given === undefined) return rebuild();
      port.current = given;
      given.onmessage = onPortMessage;
      // The token asked for as this build loaded, or (when that one is near its end, or was for
      // an earlier build) a new one; either way asked again while the platform cannot give one.
      // Only while this port and this frame element are still the frame's.
      const wanted = () => port.current === given && frame.current === current;
      const early =
        first.current?.build === build.n ? first.current.token : undefined;
      let issued = early === undefined ? undefined : await early;
      if (!wanted() || (early !== undefined && issued === undefined)) return;
      if (
        issued === undefined ||
        issued.expiresAt - Date.now() / 1000 <= freshSeconds
      ) {
        issued = (await tokenWhile(wanted))?.issued;
      }
      if (issued === undefined || !wanted()) return;
      given.postMessage({
        bb: 1,
        type: "init",
        token: issued.token,
        expiresAt: issued.expiresAt,
        me: me.me,
        app: { id: app.id, name: app.name },
        home: me.workspace.id,
        workspaces: issued.workspaces,
        path: build.path,
        theme: themeNow.current,
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [app, me, onNavigate, onSearch, rebuild, build, token, tokenWhile]);

  // The workspace's apps changed (one installed, replaced or removed): tell the frame what it
  // may use now. A frame not yet ready gets a list asked for from now on, in `init`.
  const seenApps = useRef(appsVersion);
  useEffect(() => {
    if (appsVersion === seenApps.current) return;
    seenApps.current = appsVersion;
    const to = port.current;
    if (to === undefined) {
      first.current = undefined;
      return;
    }
    void token().then((issued) => {
      if (to !== port.current || typeof issued === "string") return;
      to.postMessage({ bb: 1, type: "apis", workspaces: issued.workspaces });
    });
  }, [appsVersion, token]);

  // The shell went light or dark: tell the frame, so its page follows.
  useEffect(() => {
    port.current?.postMessage({ bb: 1, type: "theme", theme });
  }, [theme]);

  // Back and forward within the app: tell the frame.
  useEffect(() => {
    if (path === lastPath.current || isLeaving.current) return;
    lastPath.current = path;
    port.current?.postMessage({ bb: 1, type: "navigate", path });
  }, [path]);

  const shown = build.n;
  // One element whether or not it is leaving, so that React keeps the frame (and its page) as
  // it is when it starts to leave.
  return (
    <>
      {/* Beneath the frame: a frame is clear until its page draws, so this shows until then,
          and is covered by the page's own first paint (its background, or its own picture of
          the page loading), not drawn over it. */}
      {!leaving && !waiting && !holding && loadedBuild !== build.n && (
        <div className="frame-state" data-quiet="">
          <Spinner size="sm" aria-hidden="true" />
          <Text type="body" color="secondary">
            Opening {app.name}
          </Text>
        </div>
      )}
      <iframe
        key={build.n}
        ref={frame}
        // A leaving frame is not "the app's frame" to anything that looks for it: only the
        // frame shown is `.app-frame`.
        className={leaving ? "app-frame-leaving" : "app-frame"}
        aria-hidden={leaving || undefined}
        tabIndex={leaving ? -1 : undefined}
        inert={leaving}
        title={app.name}
        sandbox={frameSandbox(window.isSecureContext)}
        allow={allowAttribute}
        // The files are found by path; the app has its whole address (query and fragment too)
        // from `init`.
        src={`/apps/${app.id}${build.path.replace(/[?#].*$/, "")}`}
        onLoad={(event) => {
          if (event.currentTarget === retired.current || isLeaving.current)
            return;
          setLoadedBuild(shown);
          loaded.current?.();
          loads.current++;
          if (loads.current > 1) rebuild();
        }}
      />
      {waiting && !leaving && (
        <div className="frame-state" role="status">
          <Spinner size="sm" aria-hidden="true" />
          <Text type="body" color="secondary">
            Cannot reach the workspace. Trying again.
          </Text>
        </div>
      )}
    </>
  );
}
