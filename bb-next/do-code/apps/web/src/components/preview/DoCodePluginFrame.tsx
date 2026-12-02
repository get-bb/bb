// do-code: the frame one installed plugin's page is shown in (see DoCodePluginPages.tsx). Kept
// apart from the page list so the rail, which is in the first load, does not pull in the
// document frame and what it brings (image dialog, syntax highlighter).
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { useThreadShells } from "../../state/entities";
import { usePeopleSidebarThreads } from "../docode/people/hooks";
import { onPluginPublished } from "../docode/pluginSignals";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import {
  DO_CODE_PLUGIN_BADGE_REFRESH,
  doCodePluginPageKey,
  type DoCodePluginPage,
} from "./DoCodePluginPages";
import {
  answerDoCodeHost,
  doCodeHostThreads,
  revealDoCodeMessage,
} from "./doCodePluginHost";

const sentence = (body: unknown, fallback: string) => {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : fallback;
};

/** Send a message in a thread as the signed-in person: `bb.host("thread.reply")`. */
async function sendDoCodeReply(
  threadId: string,
  text: string,
  via: { id: string; name: string },
): Promise<void> {
  const response = await fetch(`/api/v1/threads/${encodeURIComponent(threadId)}/messages`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, requestId: crypto.randomUUID(), via }),
  });
  if (!response.ok) {
    throw new Error(sentence(await response.json().catch(() => null), "The message could not be sent"));
  }
}


/**
 * One page of an installed plugin, in the app's frame for a page that is not the app's
 * (sandboxed, no origin of the app's, in the app's theme). What it asks with `bb.request`
 * reaches its plugin's server part and nothing else: inside the thread it is beside, or with
 * no thread the plugin's copy beside its workspace. What it asks with `bb.host` the app
 * answers itself (`answerDoCodeHost`): open a thread or an https link, list the threads on
 * screen, ask the rail's count again.
 */
export function DoCodePluginFrame(props: {
  page: DoCodePluginPage;
  threadId: string | null;
}) {
  const { page, threadId } = props;
  const holder = useRef<HTMLDivElement>(null);
  // The page keeps the link it was loaded from until the plugin is installed again: a link is
  // signed anew each time the list is asked for, and that alone must not load the page again.
  const [shown, setShown] = useState<{ hash: string; url: string } | null>(null);
  if (page.url !== null && shown?.hash !== page.hash && page.expiresAt > Date.now()) {
    setShown({ hash: page.hash, url: page.url });
  }
  const { workspaceId, pluginId } = page;
  const navigate = useNavigate();
  // The threads the sidebar shows for the workspace on screen, read when a page asks.
  const shells = usePeopleSidebarThreads(useThreadShells());
  const listed = useRef(shells);
  useEffect(() => {
    listed.current = shells;
  });
  // What the plugin publishes beside its workspace (`bb.ui.publish`) is handed to its page,
  // which hears it with `bb.subscribe(topic, …)`.
  useEffect(
    () =>
      onPluginPublished((published) => {
        if (published.pluginId !== pluginId || published.workspaceId !== workspaceId) return;
        holder.current
          ?.querySelector("iframe")
          ?.contentWindow?.postMessage(
            { bbd: "published", topic: published.topic, data: published.data },
            "*",
          );
      }),
    [workspaceId, pluginId],
  );
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const target = holder.current?.querySelector("iframe")?.contentWindow;
      if (target === null || target === undefined || event.source !== target) return;
      const data = event.data as { bbd?: unknown; id?: unknown; name?: unknown; payload?: unknown };
      if (data === null || typeof data !== "object") return;
      if (data.bbd !== "request" && data.bbd !== "host") return;
      if (typeof data.name !== "string") return;
      const answer = (result: object) =>
        target.postMessage({ bbd: "result", id: data.id, ...result }, "*");
      if (data.bbd === "host") {
        void Promise.resolve(
          answerDoCodeHost(data.name, data.payload ?? null, {
            openThread: (id, messageId) => {
              void navigate({ to: "/$threadId", params: { threadId: id } });
              if (messageId !== null) revealDoCodeMessage(messageId);
            },
            // The click was in the frame, which lends the app its activation: not a popup.
            openLink: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
            threads: () => doCodeHostThreads(listed.current),
            refreshBadge: () =>
              window.dispatchEvent(
                new CustomEvent(DO_CODE_PLUGIN_BADGE_REFRESH, {
                  detail: { workspaceId, pluginId },
                }),
              ),
            reply: (threadId, text) =>
              sendDoCodeReply(threadId, text, { id: pluginId, name: page.plugin }),
          }),
        ).then(answer);
        return;
      }
      const plugin = encodeURIComponent(pluginId);
      const asked = fetch(
        threadId === null
          ? `/api/v1/installed/${plugin}/ask`
          : `/api/v1/installed/${plugin}/request/${encodeURIComponent(threadId)}`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...(threadId === null ? { workspaceId } : {}),
            name: data.name,
            payload: data.payload ?? null,
          }),
        },
      ).then(async (response) => {
        const body = (await response.json().catch(() => null)) as { result?: unknown } | null;
        if (!response.ok) throw new Error(sentence(body, "The plugin did not answer."));
        return body?.result ?? null;
      });
      asked.then(
        (value) => answer({ ok: true, value }),
        (error: unknown) =>
          answer({ ok: false, error: error instanceof Error ? error.message : String(error) }),
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [threadId, workspaceId, pluginId, navigate]);

  return (
    <div
      ref={holder}
      className="flex min-h-0 flex-1 flex-col"
      data-do-code-plugin-page={doCodePluginPageKey(page)}
    >
      {shown === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
          This page cannot be shown here.
        </div>
      ) : (
        <HtmlRenderDocument
          key={shown.hash}
          src={shown.url}
          title={page.title}
          className="min-h-0 w-full flex-1 border-0"
        />
      )}
    </div>
  );
}
