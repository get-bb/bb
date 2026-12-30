import {
  Device,
  Ui,
  Shell,
  Workspace,
  Navigate,
  Threads,
  ThreadsView,
  type Client,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { GitDiff } from "bb-plugin-bb--git/contract";
import { PullRequestStatus } from "./contract";
import { DiffPullRequest } from "./ui/DiffPullRequest";
import {
  THREAD_INFO_ROW_GROUPS,
  THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin/ui";
import {
  PullRequestSegmentAction,
  PullRequestSegmentSummary,
  usePullRequestSegmentVisible,
} from "./ui/PullRequestContextSegment";
import { PullRequestContextCardRow } from "./ui/PullRequestContextCardRow";
import { PullRequestInfoRow } from "./ui/PullRequestInfoRow";
import {
  PullRequestsContextCardSection,
  PullRequestsInfoSection,
} from "./ui/PullRequestsSection";
import {
  PullRequestRowMetadata,
  usePullRequestRows,
} from "./ui/PullRequestRowMetadata";

export default definePlugin({
  inject: [
    Device,
    Ui,
    Shell,
    Workspace,
    Navigate,
    PullRequestStatus,
    Threads,
    ThreadsView,
  ],
  optional: [GitDiff],
  apply(ctx) {
    registerPullRequests(ctx.threadsView);
    ctx.inject([GitDiff], ({ bbGitDiff }) =>
      bbGitDiff.actions.add({ id: "pull-request", component: DiffPullRequest }),
    );
  },
});

function registerPullRequests(ui: Client<typeof ThreadsView, "app">) {
  ui.contextItem.add({
    id: "pull-request",
    title: "Pull request",
    group: THREAD_INFO_ROW_GROUPS.pullRequest,
    order: 10,
    banner: {
      summary: PullRequestSegmentSummary,
      action: PullRequestSegmentAction,
      useVisible: usePullRequestSegmentVisible,
    },
    card: { row: PullRequestContextCardRow },
  });
  ui.contextItem.add({
    id: "pull-requests",
    title: "Pull requests",
    group: THREAD_INFO_SECTION_GROUPS.related,
    order: 25,
    card: { section: PullRequestsContextCardSection },
  });
  ui.infoRow.add({
    id: "pull-request",
    group: THREAD_INFO_ROW_GROUPS.pullRequest,
    order: 10,
    component: PullRequestInfoRow,
  });
  ui.infoSection.add({
    id: "pull-requests",
    group: THREAD_INFO_SECTION_GROUPS.related,
    order: 35,
    component: PullRequestsInfoSection,
  });
  ui.rowMetadata.add({
    id: "pull-request",
    useData: usePullRequestRows,
    component: PullRequestRowMetadata,
  });
}
