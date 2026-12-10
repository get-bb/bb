import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { defineSplit } from "@/lib/define-split";
import {
  toggleNotificationCenter,
  useNotificationCenterState,
} from "@/lib/notifications/notification-store";

const NotificationCenterPanel = defineSplit<{ open: boolean }>({
  id: "notification-center",
  load: () =>
    import("./NotificationCenterPanel").then(
      (module) => module.NotificationCenterPanel,
    ),
  loading: () => null,
  tier: "preload",
  mountWhen: ({ open }) => open,
  keepMounted: true,
});

export function NotificationCenter() {
  const { open } = useNotificationCenterState();

  useAppCommandHandler("notifications.open", () => {
    toggleNotificationCenter();
    return true;
  });

  return <NotificationCenterPanel open={open} />;
}
