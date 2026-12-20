import {
  defineSlot,
  type AppSlots,
  threadContextItem,
  threadInfoRow,
  threadInfoSection,
  threadRowMetadata,
} from "@get-bb/plugin-sdk/next/app";
import { definePlugin } from "@get-bb/plugin-sdk/next";
import { pullRequestStatus } from "./service";
import { DiffPullRequest } from "./ui/DiffPullRequest";
import {
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin-sdk/app";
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

const diffActions = defineSlot<{ environmentId: string }>(
  "bb--git:diff-actions",
);

export default definePlugin({
  runtime: "app",
  inject: ["slots", "threads", pullRequestStatus],
  apply(ctx) {
    registerPullRequests(ctx.slots);
    ctx.slots.register(diffActions, {
      id: "pull-request",
      component: DiffPullRequest,
    });
  },
});

function registerPullRequests(ui: AppSlots) {
  ui.register(threadContextItem, {
    id: "pull-request",
    title: "Pull request",
    group: experimental_THREAD_INFO_ROW_GROUPS.pullRequest,
    order: 10,
    banner: {
      summary: PullRequestSegmentSummary,
      action: PullRequestSegmentAction,
      useVisible: usePullRequestSegmentVisible,
    },
    card: { row: PullRequestContextCardRow },
  });
  ui.register(threadContextItem, {
    id: "pull-requests",
    title: "Pull requests",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 25,
    card: { section: PullRequestsContextCardSection },
  });
  ui.register(threadInfoRow, {
    id: "pull-request",
    group: experimental_THREAD_INFO_ROW_GROUPS.pullRequest,
    order: 10,
    component: PullRequestInfoRow,
  });
  ui.register(threadInfoSection, {
    id: "pull-requests",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 35,
    component: PullRequestsInfoSection,
  });
  ui.register(threadRowMetadata, {
    id: "pull-request",
    useData: usePullRequestRows,
    component: PullRequestRowMetadata,
  });
}
