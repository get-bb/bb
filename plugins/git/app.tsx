import {
  navigate,
  defineSlot,
  type AppSlots,
  threadContextItem,
  threadInfoRow,
  threadInfoSection,
  appOverlay,
  tab,
} from "@get-bb/plugin-sdk/next/app";
import {
  legacy,
  slots,
  threads,
  environments,
  defineAppPlugin,
  type AppOutlet,
} from "@get-bb/plugin-sdk/next";
import { useState } from "react";
import {
  type PluginAppBuilder,
  experimental_lazy,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin-sdk/app";
import { GIT_DIFF_TAB_ID } from "./contract.js";
import { GitChangesContextCardRow } from "./ui/context-card/GitChangesContextCardRow.js";
import { WorktreesContextCardSection } from "./ui/context-card/WorktreesContextCardSection.js";
import { WorktreesInfoSection } from "./ui/info/WorktreesInfoSection.js";
import { useDiffTabVisible } from "./ui/diff/diff-tab-visible.js";
import { gitDiffTabTarget } from "./ui/diff-tab-target.js";
import {
  BranchInfoRow,
  GitStatusInfoRow,
  MergeBaseInfoRow,
} from "./ui/info/GitInfoRows.js";
import { CommitsInfoSection } from "./ui/info/CommitsInfoSection.js";
import { UncommittedChangesInfoSection } from "./ui/info/UncommittedChangesInfoSection.js";
import {
  changedFilesSegmentPart,
  useChangedFilesSegmentVisible,
} from "./ui/segment/ChangedFilesSegment.js";
import { commitThreadAction } from "./ui/commit/commit-action.js";
import { useCommitDialogTarget } from "./ui/commit/commit-store.js";

const LazyCommitDialogOverlay = experimental_lazy(() =>
  import("./ui/commit/CommitDialog.js").then((module) => ({
    default: module.CommitDialogOverlay,
  })),
);

function CommitDialogOverlay() {
  const target = useCommitDialogTarget();
  const [opened, setOpened] = useState(false);
  if (target !== null && !opened) setOpened(true);
  return opened ? <LazyCommitDialogOverlay /> : null;
}

const TOGGLE_DIFF_COMMAND_ID = "toggle-diff";

const diffActions = defineSlot<{ environmentId: string }>(
  "bb--git:diff-actions",
);

const worktreeBadges = defineSlot<{ environmentId: string }>(
  "bb--git:worktree-badges",
);

export default defineAppPlugin({
  inject: { navigation: navigate, legacy, slots, threads, environments },
  apply(ctx) {
    registerGit(
      ctx.legacy,
      ctx.slots,
      ctx.slots.declare(diffActions),
      ctx.slots.declare(worktreeBadges),
    );
  },
});

function registerGit(
  app: PluginAppBuilder,
  ui: AppSlots,
  Actions: AppOutlet<{ environmentId: string }>,
  Badges: AppOutlet<{ environmentId: string }>,
) {
  const DiffTab = experimental_lazy(() =>
    import("./ui/diff/DiffTab.js").then((module) => ({
      default: module.createDiffTab(Actions),
    })),
  );
  app.commands.register({
    id: TOGGLE_DIFF_COMMAND_ID,
    title: "Toggle diff",
    defaultShortcut: { key: "d", mod: true },
    isAvailable: (context) => context.threadId !== null,
    run(context) {
      context.panel.toggleTab({
        tab: {
          id: GIT_DIFF_TAB_ID,
          context: { kind: "thread" },
          availability: "fixed",
        },
      });
    },
  });
  ui.register(tab, {
    context: { kind: "thread" },
    availability: "fixed",
    id: GIT_DIFF_TAB_ID,
    title: "Diff",
    icon: "FileDiff",
    layout: "flush",
    component: DiffTab,
    useVisible: useDiffTabVisible,
    target: gitDiffTabTarget,
  });
  ui.register(threadInfoRow, {
    id: "branch",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 10,
    component: BranchInfoRow,
  });
  ui.register(threadInfoRow, {
    id: "merge-base",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 20,
    component: MergeBaseInfoRow,
  });
  ui.register(threadInfoRow, {
    id: "git-status",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 30,
    component: GitStatusInfoRow,
  });
  ui.register(threadInfoSection, {
    id: "commits",
    group: experimental_THREAD_INFO_SECTION_GROUPS.changes,
    order: 10,
    component: CommitsInfoSection,
  });
  ui.register(threadInfoSection, {
    id: "uncommitted-changes",
    group: experimental_THREAD_INFO_SECTION_GROUPS.changes,
    order: 20,
    component: UncommittedChangesInfoSection,
  });
  ui.register(threadInfoSection, {
    id: "worktrees",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 30,
    component: WorktreesInfoSection,
  });
  ui.register(threadContextItem, {
    id: "worktrees",
    title: "Worktrees",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 20,
    card: { section: WorktreesContextCardSection },
  });
  ui.register(threadContextItem, {
    id: "changed-files",
    title: "Changed files",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 10,
    banner: {
      summary: changedFilesSegmentPart("summary"),
      action: changedFilesSegmentPart("action"),
      details: changedFilesSegmentPart("details", Badges),
      useVisible: useChangedFilesSegmentVisible,
    },
    card: { row: GitChangesContextCardRow },
  });
  app.slots.experimental_threadAction(commitThreadAction);
  ui.register(appOverlay, {
    id: "commit-dialog",
    component: CommitDialogOverlay,
  });
}
