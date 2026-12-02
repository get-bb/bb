/**
 * do-code: a notice when someone mentions the person, or writes to them in a direct message,
 * while they are not looking at that place (docs/proposals/channels.md, step 4). The cheap
 * version, on the path threads notify by (ThreadNotificationCoordinator): heard on the page's
 * own socket, so only while a tab is open. In front, a toast that opens the place; behind,
 * the system's notification (one per message however many tabs are open: they share its tag),
 * and the sound, as the person's notification settings say. Nothing is pushed by the server.
 */
import type { ChannelMessage } from "@do-code/protocol";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { MessageSquareIcon } from "~/lib/icons";
import { toastManager } from "~/toasts";
import { getClientSettings } from "../../hooks/useSettings";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { authorFrom } from "./channels.logic";
import { teamPeople, useTeamStores } from "./channelsStore";

const BODY_CHARS = 160;

export function ChannelNotices() {
  const { teams, stores } = useTeamStores();
  const navigate = useNavigate();
  const router = useRouter();

  useEffect(() => {
    const stops: (() => void)[] = [];
    for (const team of teams) {
      const store = stores.get(team.id);
      if (store === undefined) continue;
      const { nameOf } = teamPeople(team);
      stops.push(
        store.onMessage((change, message: ChannelMessage) => {
          if (change !== "posted" || message.author === `person:${store.me}`) return;
          const channel = store.state().channels.get(message.channelId);
          if (channel === undefined) return;
          const direct = channel.kind === "direct";
          if (!direct && !message.mentions.includes(store.me)) return;
          const front = document.visibilityState === "visible" && document.hasFocus();
          const path = `/channels/${team.id}/${channel.id}`;
          const here = router.state.location;
          const thread = (here.search as { thread?: unknown }).thread;
          const seen =
            here.pathname === path && (message.parentId === null || thread === message.parentId);
          if (front && seen) return;

          const who = authorFrom(message.author, nameOf).name;
          const title = direct ? who : `${who} mentioned you in #${channel.name}`;
          const body =
            message.text.length > BODY_CHARS
              ? `${message.text.slice(0, BODY_CHARS)}…`
              : message.text;
          const open = () =>
            void navigate({
              to: "/channels/$workspaceId/$channelId",
              params: { workspaceId: team.id, channelId: channel.id },
              search: message.parentId === null ? {} : { thread: message.parentId },
            });
          const settings = getClientSettings();
          if (hasNotificationSound(settings.notificationMode))
            void playNotificationSound("input", () =>
              hasNotificationSound(getClientSettings().notificationMode),
            );
          if (front) {
            if (!settings.inAppNotificationsEnabled) return;
            const id = toastManager.add({
              type: "info",
              title,
              description: body,
              data: {
                hideCopyButton: true,
                leadingIcon: <MessageSquareIcon aria-hidden className="size-4" />,
              },
              actionProps: {
                children: "Open",
                onClick: () => {
                  toastManager.close(id);
                  open();
                },
              },
            });
            return;
          }
          if (
            !hasDesktopNotifications(settings.notificationMode) ||
            typeof Notification === "undefined" ||
            Notification.permission !== "granted"
          )
            return;
          try {
            const notification = new Notification(title, {
              body,
              tag: `channel:${message.id}`,
              silent: true,
            });
            notification.addEventListener("click", () => {
              notification.close();
              window.focus();
              open();
            });
          } catch {
            // Some browsers have Notification and refuse to show one.
          }
        }),
      );
    }
    return () => {
      for (const stop of stops) stop();
    };
  }, [teams, stores, navigate, router]);

  return null;
}
