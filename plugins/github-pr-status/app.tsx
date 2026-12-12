import { legacy, slots, defineAppPlugin } from "@get-bb/plugin-sdk/next";
import { DiffPullRequest } from "./ui/DiffPullRequest";
import {
  type PluginAppBuilder,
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

export default defineAppPlugin({
  inject: { legacy, slots },
  apply(ctx) {
    registerPullRequests(ctx.legacy);
    ctx.slots.register("bb--git:diff-actions", {
      id: "pull-request",
      component: DiffPullRequest,
    });
  },
});

function registerPullRequests(app: PluginAppBuilder) {
  app.slots.experimental_threadContextItem({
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
  app.slots.experimental_threadContextItem({
    id: "pull-requests",
    title: "Pull requests",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 25,
    card: { section: PullRequestsContextCardSection },
  });
  app.slots.experimental_threadInfoRow({
    id: "pull-request",
    group: experimental_THREAD_INFO_ROW_GROUPS.pullRequest,
    order: 10,
    component: PullRequestInfoRow,
  });
  app.slots.experimental_threadInfoSection({
    id: "pull-requests",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 35,
    component: PullRequestsInfoSection,
  });
  app.slots.experimental_threadRowMetadata({
    id: "pull-request",
    useData: usePullRequestRows,
    component: PullRequestRowMetadata,
  });
}
