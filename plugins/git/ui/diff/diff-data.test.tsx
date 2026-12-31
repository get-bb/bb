// @vitest-environment jsdom

import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { useEffect, useSyncExternalStore } from "react";
import { afterEach, expect, it } from "vitest";
import { renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import type { GitFilesResult, WorkspaceDiffTarget } from "../../contract.js";
import { useDiffFiles } from "./diff-data.js";
import { makeDiffFileEntry } from "./diff-file-fixtures.js";
import {
  gitService,
  gitApp,
  type GitHandlers,
} from "../test-thread-context.js";

afterEach(cleanup);

const UNCOMMITTED: WorkspaceDiffTarget = { type: "uncommitted" };
let target: WorkspaceDiffTarget = { type: "uncommitted" };
const listeners = new Set<() => void>();

function selectTarget(next: WorkspaceDiffTarget) {
  target = next;
  for (const listener of listeners) listener();
}

function Files() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => target,
  );
  const files = useDiffFiles({
    environmentId: "env_1",
    target: current,
    ignoreWhitespace: false,
    enabled: true,
  });
  const result = files.shown?.result;
  return (
    <output aria-label="files" data-loading={files.isLoading}>
      {files.shown?.target.type}:
      {result?.outcome === "available"
        ? result.files.map((file) => file.path).join(",")
        : ""}
    </output>
  );
}

function filesFor(path: string): GitFilesResult {
  return {
    outcome: "available",
    files: [makeDiffFileEntry({ path, revision: "r1" })],
    truncated: false,
    shortstat: "",
    mergeBaseRef: null,
    initialPatches: [],
    repos: [],
  };
}

it("keeps the previous file list and its target while another target loads", async () => {
  const pending: ((value: GitFilesResult) => void)[] = [];
  const rpc: GitHandlers = {
    files: ({ target: requested }) =>
      requested.type === "uncommitted"
        ? filesFor("uncommitted.ts")
        : new Promise<GitFilesResult>((resolve) => {
            pending.push(resolve);
          }),
  };
  renderSlot(
    { component: Files },
    {},
    {
      services: [gitService(rpc)],
      pluginId: "bb--git",
      appContext: gitApp,
    },
  );
  const output = () => screen.getByRole("status", { name: "files" });
  await waitFor(() =>
    expect(output().textContent).toBe("uncommitted:uncommitted.ts"),
  );

  act(() => selectTarget({ type: "all", mergeBaseBranch: "main" }));
  expect(output().textContent).toBe("uncommitted:uncommitted.ts");
  expect(output().getAttribute("data-loading")).toBe("false");

  await waitFor(() => expect(pending.length).toBeGreaterThan(0));
  act(() => {
    for (const resolve of pending) resolve(filesFor("all.ts"));
  });
  await waitFor(() => expect(output().textContent).toBe("all:all.ts"));
});

it("counts a list from an earlier visit as still loading until the new read has arrived", async () => {
  let path = "old.ts";
  let live = true;
  const changes = new Set<() => void>();
  const setLive = (next: boolean) => {
    live = next;
    for (const change of changes) change();
  };
  const settled: string[] = [];
  function Visit() {
    const enabled = useSyncExternalStore(
      (listener) => {
        changes.add(listener);
        return () => changes.delete(listener);
      },
      () => live,
    );
    const { shown, isFetching } = useDiffFiles({
      environmentId: "env_visit",
      target: UNCOMMITTED,
      ignoreWhitespace: false,
      enabled,
    });
    const shownPath =
      shown?.result.outcome === "available"
        ? shown.result.files[0]?.path
        : undefined;
    useEffect(() => {
      if (enabled && !isFetching && shownPath) settled.push(shownPath);
    }, [enabled, isFetching, shownPath]);
    return <output aria-label="visit">{shownPath}</output>;
  }
  renderSlot(
    { component: Visit },
    {},
    {
      services: [gitService({ files: () => filesFor(path) })],
      pluginId: "bb--git",
      appContext: gitApp,
    },
  );
  const text = () => screen.getByRole("status", { name: "visit" }).textContent;
  await waitFor(() => expect(settled).toEqual(["old.ts"]));

  act(() => setLive(false));
  expect(text()).toBe("old.ts");
  path = "new.ts";
  act(() => setLive(true));

  await waitFor(() => expect(settled).toEqual(["old.ts", "new.ts"]));
  expect(text()).toBe("new.ts");
});
