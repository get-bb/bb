/**
 * One app's frontend in a frame, and the messages of docs/protocol/4-frames.md. The frame's
 * files carry a sandbox header, so its origin is opaque: messages to it go to "*", and a message
 * from it is accepted only when it comes from this frame's window.
 */
import { useEffect, useRef } from "react";
import { api, CallFailed, type AppInfo, type Me } from "./api.ts";

export function AppFrame({
  app,
  me,
  path,
  onSignedOut,
}: {
  app: AppInfo;
  me: Me;
  path: string;
  onSignedOut: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  // The frame is loaded once, at the path the shell was opened on; later moves are messages.
  const firstPath = useRef(path);
  const lastPath = useRef(path);

  useEffect(() => {
    const post = (message: Record<string, unknown>) =>
      frame.current?.contentWindow?.postMessage({ bb: 1, ...message }, "*");

    const token = async () => {
      try {
        return await api.frameToken(app.id);
      } catch (failure) {
        if (failure instanceof CallFailed && failure.status === 401) {
          post({ type: "signed-out" });
          onSignedOut();
        }
        return undefined;
      }
    };

    const onMessage = async (event: MessageEvent) => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return;
      const message = event.data;
      if (typeof message !== "object" || message === null || message.bb !== 1) return;
      if (message.type === "ready") {
        const issued = await token();
        if (issued === undefined) return;
        post({
          type: "init",
          token: issued.token,
          expiresAt: issued.expiresAt,
          me: me.me,
          app: { id: app.id, name: app.name },
          home: me.workspace.id,
          workspaces: issued.workspaces,
          path: firstPath.current,
        });
      } else if (message.type === "token") {
        const issued = await token();
        if (issued !== undefined)
          post({ type: "token", token: issued.token, expiresAt: issued.expiresAt });
      } else if (
        message.type === "navigate" &&
        typeof message.path === "string" &&
        message.path.startsWith("/")
      ) {
        lastPath.current = message.path;
        const address = `/a/${app.id}${message.path}`;
        if (message.replace === true) history.replaceState(null, "", address);
        else history.pushState(null, "", address);
      } else if (message.type === "title" && typeof message.title === "string") {
        document.title = message.title;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [app, me, onSignedOut]);

  // Back and forward within the app: tell the frame.
  useEffect(() => {
    if (path === lastPath.current) return;
    lastPath.current = path;
    frame.current?.contentWindow?.postMessage({ bb: 1, type: "navigate", path }, "*");
  }, [path]);

  return (
    <iframe
      ref={frame}
      className="app-frame"
      title={app.name}
      src={`/apps/${app.id}${firstPath.current}`}
    />
  );
}
