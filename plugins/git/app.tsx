import {
  Device,
  Ui,
  Workspace,
  Environments,
  Hosts,
  Navigate,
  Shell,
  Threads,
  ThreadsView,
  type Client,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { useState } from "react";
import {
  lazy,
  THREAD_INFO_ROW_GROUPS,
  THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin/ui";
import { GIT_DIFF_TAB_ID, GitDiff } from "./contract.js";
import { GitService } from "./rpc-contract.js";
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

const LazyCommitDialogOverlay = lazy(() =>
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

const DiffTab = lazy(() =>
  import("./ui/diff/DiffTab.js").then((module) => ({
    default: module.DiffTab,
  })),
);

export default definePlugin({
  inject: [
    Device,
    Ui,
    Workspace,
    Environments,
    GitService,
    Hosts,
    Navigate,
    Shell,
    Threads,
    ThreadsView,
  ],
  provides: [GitDiff],
  apply(ctx) {
    registerGit(ctx.shell, ctx.threadsView);
  },
});

function registerGit(
  shell: Client<typeof Shell, "app">,
  ui: Client<typeof ThreadsView, "app">,
) {
  shell.command.add({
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
  shell.tab.add({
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
  ui.infoRow.add({
    id: "branch",
    group: THREAD_INFO_ROW_GROUPS.git,
    order: 10,
    component: BranchInfoRow,
  });
  ui.infoRow.add({
    id: "merge-base",
    group: THREAD_INFO_ROW_GROUPS.git,
    order: 20,
    component: MergeBaseInfoRow,
  });
  ui.infoRow.add({
    id: "git-status",
    group: THREAD_INFO_ROW_GROUPS.git,
    order: 30,
    component: GitStatusInfoRow,
  });
  ui.infoSection.add({
    id: "commits",
    group: THREAD_INFO_SECTION_GROUPS.changes,
    order: 10,
    component: CommitsInfoSection,
  });
  ui.infoSection.add({
    id: "uncommitted-changes",
    group: THREAD_INFO_SECTION_GROUPS.changes,
    order: 20,
    component: UncommittedChangesInfoSection,
  });
  ui.infoSection.add({
    id: "worktrees",
    group: THREAD_INFO_SECTION_GROUPS.related,
    order: 30,
    component: WorktreesInfoSection,
  });
  ui.contextItem.add({
    id: "worktrees",
    title: "Worktrees",
    group: THREAD_INFO_SECTION_GROUPS.related,
    order: 20,
    card: { section: WorktreesContextCardSection },
  });
  ui.contextItem.add({
    id: "changed-files",
    title: "Changed files",
    group: THREAD_INFO_ROW_GROUPS.git,
    order: 10,
    banner: {
      summary: changedFilesSegmentPart("summary"),
      action: changedFilesSegmentPart("action"),
      details: changedFilesSegmentPart("details"),
      useVisible: useChangedFilesSegmentVisible,
    },
    card: { row: GitChangesContextCardRow },
  });
  ui.action.add(commitThreadAction);
  shell.appOverlay.add({
    id: "commit-dialog",
    component: CommitDialogOverlay,
  });
}
