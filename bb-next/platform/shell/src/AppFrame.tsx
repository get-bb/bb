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
import { useCallback, useEffect, useRef, useState } from "react";
import { api, CallFailed, type AppInfo, type Me } from "./api.ts";

const sandbox = "allow-scripts allow-forms allow-popups allow-downloads";

/** How long the shell waits for a frame to say it has seen `signed-out` before replacing it. */
const signedOutWaitMs = 1000;

/** Each open frame's way of being told the person is signed out. */
const frames = new Set<() => Promise<void>>();

/** Tells every open frame the person is signed out, and waits (a second at most) until each has seen it. */
export const tellFramesSignedOut = () =>
  Promise.all([...frames].map((tell) => tell())).then(() => undefined);

export function AppFrame({
  app,
  me,
  path,
  onNavigate,
  onSignedOut,
}: {
  app: AppInfo;
  me: Me;
  path: string;
  /** Changes the shell's address (pushing, or replacing), as the shell's own navigation does. */
  onNavigate: (address: string, replace?: boolean) => void;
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
    port.current?.close();
    port.current = undefined;
    loads.current = 0;
    lastPath.current = "/";
    onNavigate(`/a/${app.id}/`, true);
    setBuild((current) => ({ n: current.n + 1, path: "/" }));
  }, [app.id, onNavigate]);

  useEffect(() => {
    /** A token, or why there is none: signed out, or the platform could not be reached. */
    const token = async () => {
      try {
        return await api.frameToken(app.id);
      } catch (failure) {
        if (failure instanceof CallFailed && failure.status === 401) {
          await tellSignedOut();
          onSignedOut();
          return "signed-out" as const;
        }
        return "unavailable" as const;
      }
    };

    const onPortMessage = async (event: MessageEvent) => {
      const message = event.data;
      const to = event.target as MessagePort;
      if (typeof message !== "object" || message === null || message.bb !== 1) return;
      if (message.type === "signed-out-seen") {
        seen.current?.();
      } else if (message.type === "token") {
        // Always answered, so that a frame never waits for good: a token, signed-out (sent
        // above), or unavailable (the platform is down or restarting; ask again later).
        const issued = await token();
        if (to !== port.current || issued === "signed-out") return;
        to.postMessage(
          issued === "unavailable"
            ? { bb: 1, type: "token-unavailable" }
            : { bb: 1, type: "token", token: issued.token, expiresAt: issued.expiresAt },
        );
      } else if (
        message.type === "navigate" &&
        typeof message.path === "string" &&
        message.path.startsWith("/")
      ) {
        lastPath.current = message.path;
        onNavigate(`/a/${app.id}${message.path}`, message.replace === true);
      } else if (message.type === "title" && typeof message.title === "string") {
        document.title = message.title;
      }
    };

    const onMessage = async (event: MessageEvent) => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return;
      const message = event.data;
      if (typeof message !== "object" || message === null || message.bb !== 1) return;
      if (message.type !== "ready") return;
      const given = event.ports[0];
      if (port.current !== undefined || given === undefined) return rebuild();
      port.current = given;
      given.onmessage = onPortMessage;
      const issued = await token();
      if (typeof issued === "string" || port.current !== given) return;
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
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [app, me, onNavigate, onSignedOut, rebuild, build, tellSignedOut]);

  // Back and forward within the app: tell the frame.
  useEffect(() => {
    if (path === lastPath.current) return;
    lastPath.current = path;
    port.current?.postMessage({ bb: 1, type: "navigate", path });
  }, [path]);

  return (
    <iframe
      key={build.n}
      ref={frame}
      className="app-frame"
      title={app.name}
      sandbox={sandbox}
      src={`/apps/${app.id}${build.path}`}
      onLoad={() => {
        loads.current++;
        if (loads.current > 1) rebuild();
      }}
    />
  );
}
