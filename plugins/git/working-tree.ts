import { defineService, remote, state } from "@get-bb/plugin-sdk/next";
import { gitRpcContract } from "./rpc-contract.js";
import { gitFilesTag, gitStatusTag } from "./contract.js";

function endpoint<K extends keyof typeof gitRpcContract>(method: K) {
  const contract = gitRpcContract[method];
  return {
    ...contract,
    method,
    description: contract.experimental_description,
  };
}

export const workingTree = defineService(
  ":workingTree",
  {
    status: state({
      ...endpoint("status"),
      keyed: true,
      tagsForKey: (key) => [gitStatusTag(key)],
    }),
    files: state(endpoint("files")),
    diff: state(endpoint("diff")),
    repos: state(endpoint("repos")),
    otherRepoChanges: state({
      ...endpoint("otherRepoChanges"),
      keyed: true,
      tagsForKey: (key) => [gitFilesTag(key)],
    }),
    workspaceStatus: remote(endpoint("workspaceStatus")),
    patches: state({
      ...endpoint("patches"),
      keyed: true,
      tagsForKey: () => [],
    }),
    fileSide: remote(endpoint("fileSide")),
    branches: state({
      ...endpoint("branches"),
      legacyGroup: { name: "refs", by: "environmentId" },
    }),
    fetchRemoteBranches: remote(endpoint("fetchRemoteBranches")),
    viewed: state({
      ...endpoint("viewed"),
      legacyGroup: { name: "viewed", by: "environmentId" },
    }),
    markViewed: remote(endpoint("markViewed")),
    clearViewed: remote(endpoint("clearViewed")),
    setMergeBase: remote(endpoint("setMergeBase")),
    refresh: remote(endpoint("refresh")),
  },
  {
    discoverable: true,
    description:
      "Git status, changed files, diffs and Viewed marks for bb environments.",
  },
);
