import { defineService, remote, state } from "@get-bb/plugin-sdk/next";
import { githubPrStatusRpcContract } from "./contract.js";
import { environmentPullRequestTag } from "./read-contract.js";

const { pullRequests, refresh, markReady, markDraft, merge } =
  githubPrStatusRpcContract;
export const pullRequestStatus = defineService(
  ":status",
  {
    pullRequests: state({
      input: pullRequests.input,
      output: pullRequests.output,
      method: "pullRequests",
      keyed: true,
      tagsForKey: (key) => [environmentPullRequestTag(key)],
      description: pullRequests.experimental_description,
    }),
    refresh: remote({
      input: refresh.input,
      output: refresh.output,
      method: "refresh",
      description: refresh.experimental_description,
    }),
    markReady: remote({
      input: markReady.input,
      output: markReady.output,
      method: "markReady",
      description: markReady.experimental_description,
    }),
    markDraft: remote({
      input: markDraft.input,
      output: markDraft.output,
      method: "markDraft",
      description: markDraft.experimental_description,
    }),
    merge: remote({
      input: merge.input,
      output: merge.output,
      method: "merge",
      description: merge.experimental_description,
    }),
  },
  {
    discoverable: true,
    description: "GitHub pull request status and actions for bb environments.",
  },
);
