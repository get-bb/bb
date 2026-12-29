import {
  Composer,
  Navigate,
  Projects,
  Shell,
  System,
  ThreadsView,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import {
  THREAD_ACTION_GROUPS as GROUPS,
  useExperiment,
} from "@get-bb/plugin/experimental-ui";
import { Sharing } from "@get-bb/plugin/experimental";
import { useEffect } from "react";
import { Share } from "./contract";
import { openQuestions, openShare } from "./dialog";
import { refreshLive } from "./live";
import { toggleNote } from "./notes";
import { useAsks, useMe, useWhoIsHere } from "./people";
import { PeopleNoteBox } from "./ui/PeopleNoteBox";
import { PeoplePage } from "./ui/PeoplePage";
import { Asks } from "./ui/Questions";
import { ShareDialog } from "./ui/ShareDialog";
import { describeHere, WhoIsHere } from "./ui/WhoIsHere";

const PERSONAL_PROJECT = "proj_personal";

// A command asks without a component, so the overlay keeps the answers here.
let sharingIsOn = false;
let several = false;

function ShareOverlay() {
  const on = useExperiment("sharing");
  const others = useMe()?.several === true;
  useEffect(() => {
    sharingIsOn = on;
    several = others;
  }, [on, others]);
  return on ? <ShareDialog /> : null;
}

/** Whether there is anybody to share with, or anybody who may invite. */
function useMayShare(): boolean {
  const me = useMe();
  return me !== undefined && (me.several || me.mayInvite);
}

export default definePlugin({
  inject: [
    Composer,
    Navigate,
    Projects,
    Share,
    Sharing,
    Shell,
    System,
    ThreadsView,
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
    ctx.shell.command.add({
      id: "write-to-people",
      title: "Write to the people in this thread",
      isAvailable: ({ threadId }) => several && threadId !== null,
      run({ threadId }) {
        if (threadId !== null) toggleNote(threadId);
      },
    });
    ctx.shell.command.add({
      id: "questions",
      title: "Show what agents wait for",
      isAvailable: () => several,
      run() {
        // Nothing says when a question is answered, so read them again.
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
              // The menu gives focus back first, or it would close the dialog.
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
        const [first] = people;
        return {
          label:
            people.length === 1 && first !== undefined
              ? first.name
              : `${people.length} here`,
          detail: describeHere(people),
          icon: "UserRound",
          run: () => openShare({ threadId: thread.id }),
        };
      },
    });
    ctx.composer.customization.add({
      id: "people-note",
      scopes: ["thread"],
      banners: [{ id: "write", component: PeopleNoteBox }],
    });
    ctx.threadsView.action.add({
      id: "write-to-people",
      title: "Write to people here",
      icon: "SideChat",
      group: GROUPS.open,
      placement: "header",
      useData: () => useMe()?.several === true,
      item: ({ data: others, thread }) =>
        others && !thread.isHidden
          ? {
              label: "Write to people here",
              icon: "SideChat",
              run: () => toggleNote(thread.id),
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
