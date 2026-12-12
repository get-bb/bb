import {
  legacy,
  slots,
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

export default defineAppPlugin({
  inject: { legacy, slots },
  apply(ctx) {
    registerGit(
      ctx.legacy,
      ctx.slots.declare<{ environmentId: string }>("diff-actions"),
    );
  },
});

function registerGit(
  app: PluginAppBuilder,
  Actions: AppOutlet<{ environmentId: string }>,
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
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: GIT_DIFF_TAB_ID,
    title: "Diff",
    icon: "FileDiff",
    layout: "flush",
    component: DiffTab,
    useVisible: useDiffTabVisible,
    experimental_target: gitDiffTabTarget,
  });
  app.slots.experimental_threadInfoRow({
    id: "branch",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 10,
    component: BranchInfoRow,
  });
  app.slots.experimental_threadInfoRow({
    id: "merge-base",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 20,
    component: MergeBaseInfoRow,
  });
  app.slots.experimental_threadInfoRow({
    id: "git-status",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 30,
    component: GitStatusInfoRow,
  });
  app.slots.experimental_threadInfoSection({
    id: "commits",
    group: experimental_THREAD_INFO_SECTION_GROUPS.changes,
    order: 10,
    component: CommitsInfoSection,
  });
  app.slots.experimental_threadInfoSection({
    id: "uncommitted-changes",
    group: experimental_THREAD_INFO_SECTION_GROUPS.changes,
    order: 20,
    component: UncommittedChangesInfoSection,
  });
  app.slots.experimental_threadInfoSection({
    id: "worktrees",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 30,
    component: WorktreesInfoSection,
  });
  app.slots.experimental_threadContextItem({
    id: "worktrees",
    title: "Worktrees",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 20,
    card: { section: WorktreesContextCardSection },
  });
  app.slots.experimental_threadContextItem({
    id: "changed-files",
    title: "Changed files",
    group: experimental_THREAD_INFO_ROW_GROUPS.git,
    order: 10,
    banner: {
      summary: changedFilesSegmentPart("summary"),
      action: changedFilesSegmentPart("action"),
      details: changedFilesSegmentPart("details"),
      useVisible: useChangedFilesSegmentVisible,
    },
    card: { row: GitChangesContextCardRow },
  });
  app.slots.experimental_threadAction(commitThreadAction);
  app.slots.experimental_appOverlay({
    id: "commit-dialog",
    component: CommitDialogOverlay,
  });
}
