import {
  Device,
  Composer,
  Navigate,
  Projects,
  Shell,
  System,
  ThreadsView,
  Ui,
} from "@get-bb/plugin";
import { useObserve, useService, definePlugin } from "@get-bb/plugin/app";
import { THREAD_ACTION_GROUPS as GROUPS } from "@get-bb/plugin/ui";
import { Sharing } from "@get-bb/plugin/bb-only";
import { useEffect } from "react";
import { Share } from "./contract";
import { openQuestions, openShare } from "./dialog";
import { refreshLive } from "./live";
import { Chat } from "./ui/Chat";
import { useAsks, useMe, useWhoIsHere } from "./people";
import { ViewerNotice } from "./ui/ViewerNotice";
import { PeoplePage } from "./ui/PeoplePage";
import { Asks } from "./ui/Questions";
import { ShareDialog } from "./ui/ShareDialog";
import { describeHere, nameHere, WhoIsHere } from "./ui/WhoIsHere";

const chatTab = {
  id: "chat",
  context: { kind: "thread" },
  availability: "fixed",
} as const;
const useChatVisible = () => useMe()?.several === true;
const PERSONAL_PROJECT = "proj_personal";

let sharingIsOn = false;
let several = false;

function ShareOverlay() {
  const on =
    useObserve(useService(System).observe()).data?.experiments.sharing === true;
  const others = useMe()?.several === true;
  useEffect(() => {
    sharingIsOn = on;
    several = others;
  }, [on, others]);
  return on ? <ShareDialog /> : null;
}

function useMayShare(): boolean {
  const me = useMe();
  return me !== undefined && (me.several || me.mayInvite);
}

export default definePlugin({
  inject: [
    Device,
    Composer,
    Navigate,
    Projects,
    Share,
    Sharing,
    Shell,
    System,
    ThreadsView,
    Ui,
  ],
  apply(ctx) {
    ctx.on("bb--share/changed", refreshLive);
    ctx.shell.appOverlay.add({ id: "share", component: ShareOverlay });
    ctx.shell.settingsSection.add({
      id: "people",
      page: "people",
      access: "everyone",
      component: PeoplePage,
    });
    ctx.shell.command.add({
      id: "share-thread",
      title: "Share this thread",
      isAvailable: ({ threadId }) => sharingIsOn && threadId !== null,
      run({ threadId }) {
        if (threadId !== null) openShare({ threadId });
      },
    });
    ctx.shell.tab.add({
      ...chatTab,
      title: "Chat",
      icon: "MessageSquare",
      layout: "flush",
      tooltip: "Chat with people in this thread",
      useVisible: useChatVisible,
      component: Chat,
    });
    ctx.shell.command.add({
      id: "toggle-chat",
      title: "Toggle thread chat",
      isAvailable: ({ threadId }) => several && threadId !== null,
      run({ panel }) {
        panel.toggleTab({ tab: chatTab });
      },
    });
    ctx.shell.command.add({
      id: "questions",
      title: "Show what agents wait for",
      isAvailable: () => several,
      run() {
        refreshLive();
        openQuestions();
      },
    });
    ctx.shell.command.add({
      id: "share-project",
      title: "Share this project",
      isAvailable: ({ projectId }) =>
        sharingIsOn && projectId !== null && projectId !== PERSONAL_PROJECT,
      run({ projectId }) {
        if (projectId !== null) openShare({ projectId });
      },
    });
    ctx.threadsView.action.add({
      id: "share",
      title: "Share",
      icon: "UserRound",
      group: GROUPS.open,
      order: 30,
      useData: useMayShare,
      item: ({ data: may, thread }) =>
        may && !thread.isHidden
          ? {
              label: "Share…",
              icon: "UserRound",
              run: () => {
                window.setTimeout(() => openShare({ threadId: thread.id }), 0);
              },
            }
          : null,
    });
    ctx.threadsView.action.add({
      id: "who-is-here",
      title: "Who is here",
      icon: "UserRound",
      group: GROUPS.open,
      placement: "header",
      useData: useWhoIsHere,
      item({ data: here, thread }) {
        const people = here.get(thread.id);
        if (people === undefined) return null;
        return {
          label: nameHere(people),
          detail: describeHere(people),
          icon: "UserRound",
          run: () => openShare({ threadId: thread.id }),
        };
      },
    });
    ctx.composer.customization.add({
      id: "thread-access",
      scopes: ["thread"],
      banners: [{ id: "viewer", component: ViewerNotice }],
    });
    ctx.threadsView.action.add({
      id: "chat",
      title: "Chat",
      icon: "MessageSquare",
      group: GROUPS.open,
      order: 10,
      placement: "header",
      useData: useChatVisible,
      item: ({ data: visible, thread, panel }) =>
        visible && !thread.isHidden
          ? {
              label: "Chat",
              detail: "Chat with people in this thread",
              icon: "MessageSquare",
              run: () => {
                panel.toggleTab({ tab: chatTab });
              },
            }
          : null,
    });
    ctx.threadsView.rowMetadata.add({
      id: "asks",
      order: 5,
      useData: useAsks,
      component: Asks,
    });
    ctx.threadsView.rowMetadata.add({
      id: "who-is-here",
      order: 90,
      useData: useWhoIsHere,
      component: WhoIsHere,
    });
  },
});
