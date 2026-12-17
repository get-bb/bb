import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { useTheme } from "@/theme/ThemeProvider";
import { useProfiles } from "@/app-shell";
import { describeError } from "@/lib/describe-error";
import { haptic } from "@/lib/haptics";
import type { ServerProfile } from "@/lib/profiles";
import { serverRouteKey } from "@/lib/routes";
import {
  ActionSheet,
  confirmDestructive,
  GroupedRow,
  Icon,
  toast,
  useSheet,
  type ActionSheetAction,
} from "@/ui";
import { addServerHref, connectEnrollHref } from "../shell/hrefs";
import { GroupedScreen } from "./GroupedScreen";
import {
  HeaderIconButton,
  ICON_ROW_SEPARATOR_INSET,
  SettingsSection,
} from "./SettingsRows";

const IS_IOS = process.env.EXPO_OS === "ios";

export function ServersScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const {
    profiles,
    activeProfile,
    connection,
    setActiveProfile,
    removeProfile,
    pinRoute,
  } = useProfiles();
  const menu = useSheet();
  const routeSheet = useSheet();
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);
  const [target, setTarget] = useState<ServerProfile | null>(null);

  const activeRouteState =
    connection !== null && connection.profile.id === activeProfile?.id
      ? connection.route
      : null;
  const hasMultipleRoutes =
    activeRouteState !== null && activeRouteState.routes.length > 1;

  const chooseRoute = (url: string | null, label: string) => {
    pinRoute(url)
      .then(() => toast.success(`Route: ${label}`))
      .catch((error: unknown) => {
        toast.error("Could not change route", {
          description: describeError(error),
        });
      });
  };

  const addServer = () => router.push("/settings/servers/add");

  const activate = (profile: ServerProfile) => {
    if (profile.id === activeProfile?.id) return;
    setActiveProfile(profile.id).catch((error: unknown) => {
      toast.error("Could not switch server", {
        description: describeError(error),
      });
    });
  };

  const remove = (profile: ServerProfile) => {
    removeProfile(profile.id)
      .then(() => toast.success(`Removed ${profile.label}`))
      .catch((error: unknown) => {
        toast.error("Could not remove server", {
          description: describeError(error),
        });
      });
  };

  const confirmRemove = (profile: ServerProfile) =>
    confirmDestructive({
      title: `Remove ${profile.label}?`,
      message:
        profile.mode === "connect"
          ? "The app forgets this server and its device credential. The phone stays listed under Devices in the getbb.app dashboard until you remove it there."
          : "The app forgets this server. Nothing on the server changes.",
      actionLabel: "Remove",
      onConfirm: () => remove(profile),
    });

  const actionsFor = (profile: ServerProfile): ActionSheetAction[] => [
    ...(IS_IOS || profile.id !== activeProfile?.id
      ? [
          {
            key: "activate",
            label: "Use this server",
            icon: "Check" as const,
            disabled: profile.id === activeProfile?.id,
            onPress: () => activate(profile),
          },
        ]
      : []),
    ...(profile.id === activeProfile?.id && hasMultipleRoutes
      ? [
          {
            key: "route",
            label: `Route (${activeRouteState.pinnedRouteUrl === null ? "Auto" : activeRouteState.activeRoute.displayName})`,
            icon: "ArrowReloadHorizontal" as const,
            onPress: () => routeSheet.present(),
          },
        ]
      : []),
    {
      key: "reauth",
      label: "Sign in again",
      icon: "Lock" as const,
      onPress: () => {
        router.push(
          profile.mode === "connect"
            ? connectEnrollHref({ profileId: profile.id })
            : addServerHref({ profileId: profile.id }),
        );
      },
    },
    {
      key: "remove",
      label: "Remove",
      icon: "Trash2",
      destructive: true,
      dismissOnPress: IS_IOS,
      onPress: () => {
        if (IS_IOS) confirmRemove(profile);
        else setConfirmingRemoval(true);
      },
    },
  ];

  const openMenu = (profile: ServerProfile) => {
    haptic("impact-heavy");
    setTarget(profile);
    menu.present();
  };

  return (
    <>
      {IS_IOS ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon="plus"
            accessibilityLabel="Add server"
            onPress={addServer}
          />
        </Stack.Toolbar>
      ) : (
        <Stack.Screen
          options={{
            headerRight: () => (
              <HeaderIconButton
                icon="Plus"
                accessibilityLabel="Add server"
                onPress={addServer}
                testID="servers-add"
              />
            ),
          }}
        />
      )}
      <GroupedScreen testID="servers-screen">
        {profiles.length === 0 ? (
          <SettingsSection footnote="No servers saved yet. Pair through getbb.app or enter a direct URL.">
            <GroupedRow
              title="Add server"
              leading="Plus"
              leadingTone="primary"
              onPress={addServer}
            />
          </SettingsSection>
        ) : (
          <SettingsSection
            title="Saved servers"
            separatorInset={ICON_ROW_SEPARATOR_INSET}
            footnote={
              IS_IOS
                ? "Tap a server to make it active."
                : "Tap a server to make it active. Long-press for more."
            }
          >
            {profiles.map((profile) => {
              const isCurrent = profile.id === activeProfile?.id;
              const routeSuffix =
                isCurrent && hasMultipleRoutes
                  ? ` · via ${activeRouteState.activeRoute.displayName}`
                  : "";
              return (
                <GroupedRow
                  key={profile.id}
                  title={profile.label}
                  subtitle={
                    IS_IOS
                      ? profile.mode === "connect"
                        ? `@${profile.handle}${routeSuffix} · ${profile.serverUrl}`
                        : `${profile.serverUrl}${routeSuffix}`
                      : `${profile.serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}${routeSuffix}`
                  }
                  leading={profile.mode === "connect" ? "Globe" : "Laptop"}
                  value={
                    IS_IOS
                      ? isCurrent && hasMultipleRoutes
                        ? activeRouteState.activeRoute.displayName
                        : profile.mode === "connect"
                          ? "bb connect"
                          : "Direct"
                      : undefined
                  }
                  selected={isCurrent}
                  accessibilityLabel={`${profile.label}, ${profile.mode === "connect" ? "bb connect" : "Direct"}, ${profile.serverUrl}`}
                  trailing={
                    IS_IOS ? (
                      isCurrent ? (
                        "checkmark"
                      ) : undefined
                    ) : (
                      <View className="h-6 w-6 items-center justify-center">
                        {isCurrent ? (
                          <Icon
                            name="CircleCheckFilled"
                            size={20}
                            color={tokens.success}
                          />
                        ) : null}
                      </View>
                    )
                  }
                  onPress={() => activate(profile)}
                  onLongPress={() => openMenu(profile)}
                  testID={`server-row-${profile.id}`}
                />
              );
            })}
          </SettingsSection>
        )}
      </GroupedScreen>

      <ActionSheet
        controller={menu}
        cancelLabel={IS_IOS || confirmingRemoval ? "Cancel" : null}
        status={
          !IS_IOS && !confirmingRemoval && target?.id === activeProfile?.id
            ? "Current"
            : undefined
        }
        presentation={confirmingRemoval ? "prompt" : "menu"}
        title={confirmingRemoval ? `Remove ${target?.label}?` : target?.label}
        message={
          confirmingRemoval
            ? target?.mode === "connect"
              ? "This removes the server and its device credential from this phone. Remove the phone separately in getbb.app → Devices."
              : "This removes the server from this phone. Nothing on the server changes."
            : target?.serverUrl
        }
        actions={
          target
            ? confirmingRemoval
              ? [
                  {
                    key: "confirm-remove",
                    label: "Remove server",
                    icon: "Trash2",
                    destructive: true,
                    onPress: () => remove(target),
                  },
                ]
              : actionsFor(target)
            : []
        }
        onDismiss={() => setConfirmingRemoval(false)}
      />

      <ActionSheet
        controller={routeSheet}
        cancelLabel={IS_IOS ? "Cancel" : null}
        title="Connection route"
        message={
          activeRouteState
            ? `Active: ${activeRouteState.activeRoute.displayName}`
            : undefined
        }
        actions={
          activeRouteState
            ? [
                {
                  key: "auto",
                  label:
                    activeRouteState.pinnedRouteUrl === null
                      ? "Automatic ✓"
                      : "Automatic",
                  icon: "RotateCcw",
                  onPress: () => chooseRoute(null, "Automatic"),
                },
                ...activeRouteState.routes.map((route) => {
                  const pinned =
                    activeRouteState.pinnedRouteUrl !== null &&
                    serverRouteKey(activeRouteState.pinnedRouteUrl) ===
                      serverRouteKey(route.url);
                  const host = route.url
                    .replace(/^https?:\/\//, "")
                    .replace(/\/$/, "");
                  return {
                    key: route.url,
                    label: `${route.displayName} (${host})${pinned ? " ✓" : ""}`,
                    icon:
                      route.kind === "relay"
                        ? ("Globe" as const)
                        : ("Laptop" as const),
                    onPress: () => chooseRoute(route.url, route.displayName),
                  };
                }),
              ]
            : []
        }
      />
    </>
  );
}
