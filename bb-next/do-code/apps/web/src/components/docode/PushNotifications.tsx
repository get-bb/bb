// do-code: push notifications, in two parts. The row in Settings turns them on and off for
// this browser and sends a test. The coordinator, mounted once with the app, gives the
// server this browser's subscription again at each start and takes the person to the thread
// a notification was about when they tap it (doCodePush.ts, public/sw.js).
import { Button } from "@astryxdesign/core/Button";
import { Switch } from "@astryxdesign/core/Switch";
import { useNavigate } from "@tanstack/react-router";
import type { ThreadId } from "@do-code/shared/types";
import { useEffect, useState } from "react";

import {
  OPEN_THREAD_MESSAGE,
  pushState,
  sendPushTest,
  syncPush,
  threadFromHash,
  turnPushOff,
  turnPushOn,
  type PushState,
} from "../../doCodePush";
import { SettingsRow } from "../settings/settingsLayout";
import { searchableSetting } from "../settings/settingsSearch";
import { errorMessage } from "./api";

const WHAT =
  "Alerts on this device when a thread finishes, fails, or needs input or approval, with Do Code closed too.";
const SAYS: Record<PushState | "checking", string> = {
  checking: WHAT,
  off: WHAT,
  on: WHAT,
  "needs-install": `${WHAT} On an iPhone or iPad, add Do Code to the Home Screen first (Share, then Add to Home Screen) and turn this on there.`,
  unsupported: "This browser cannot receive push notifications.",
  blocked:
    "Notifications are blocked for Do Code here. Allow them in the browser's or the system's settings, then turn this on.",
};

export function PushNotificationSettings() {
  const [state, setState] = useState<PushState | "checking">("checking");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void pushState().then((found) => {
      if (live) setState(found);
    });
    return () => {
      live = false;
    };
  }, []);

  const act = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setNote(null);
    try {
      setNote(await work());
    } catch (cause) {
      setNote(errorMessage(cause));
      setState(await pushState().catch(() => "off" as const));
    }
    setBusy(false);
  };

  return (
    <SettingsRow
      {...searchableSetting("push-notifications")}
      description={<span data-push-notifications={state}>{note ?? SAYS[state]}</span>}
      control={
        <div className="flex items-center gap-2">
          {state === "on" ? (
            <Button
              size="sm"
              label="Send a test"
              isDisabled={busy}
              onClick={() =>
                void act(async () =>
                  (await sendPushTest())
                    ? "A test is on its way to this device."
                    : "The test could not be sent. Turn this off and on again.",
                )
              }
            />
          ) : null}
          <Switch
            size="sm"
            label="Push notifications"
            isLabelHidden
            value={state === "on"}
            isDisabled={
              busy || state === "checking" || state === "unsupported" || state === "needs-install"
            }
            onChange={(checked) =>
              void act(async () => {
                setState(checked ? await turnPushOn() : await turnPushOff());
                return null;
              })
            }
          />
        </div>
      }
    />
  );
}

export function PushNotificationCoordinator() {
  const navigate = useNavigate();
  // A page opened by a tap on a notification is now opened at the thread itself; one opened by
  // an earlier service worker is told its thread in the address's hash.
  const [wanted, setWanted] = useState<string | null>(() => threadFromHash(window.location.hash));

  useEffect(() => void syncPush(), []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const heard = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; threadId?: unknown } | null;
      if (data?.type !== OPEN_THREAD_MESSAGE || typeof data.threadId !== "string") return;
      setWanted(threadFromHash(`#do-code-thread=${data.threadId}`));
    };
    navigator.serviceWorker.addEventListener("message", heard);
    return () => navigator.serviceWorker.removeEventListener("message", heard);
  }, []);

  useEffect(() => {
    if (wanted === null) return;
    setWanted(null);
    void navigate({
      to: "/$threadId",
      params: { threadId: wanted as ThreadId },
    });
  }, [navigate, wanted]);

  return null;
}
