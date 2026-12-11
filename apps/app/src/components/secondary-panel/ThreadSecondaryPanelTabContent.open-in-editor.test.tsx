// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostFilePreviewTabContent,
  ProjectFilePreviewTabContent,
} from "./ThreadSecondaryPanelTabContent";
import type { FilePreview } from "@bb/client-core";

interface PreviewQuery {
  data: FilePreview | undefined;
  error: Error | null;
  isFetching: boolean;
  isLoading: boolean;
  refetch: () => void;
}

const queries = vi.hoisted(() => ({
  byPath: new Map<string, PreviewQuery>(),
  otherKey: null as PreviewQuery | null,
}));

function loaded(path: string): PreviewQuery {
  return {
    data: {
      kind: "text",
      content: "hello",
      mimeType: "text/plain",
      name: path.split("/").at(-1),
      path,
      url: `/content/${path}`,
    },
    error: null,
    isFetching: false,
    isLoading: false,
    refetch: vi.fn(),
  };
}

function queryFor(path: string): PreviewQuery {
  return (
    queries.byPath.get(path) ?? {
      data: undefined,
      error: null,
      isFetching: true,
      isLoading: true,
      refetch: vi.fn(),
    }
  );
}

vi.mock("@/hooks/queries/environment-queries", () => ({
  useEnvironment: () => ({
    data: { hostId: "host_remote", path: "/workspace", projectId: "proj_1" },
  }),
}));

vi.mock("@/hooks/queries/file-preview-queries", () => ({
  useProjectFilePreview: (_projectId: string, path: string) => queryFor(path),
  useThreadHostFilePreview: (
    _threadId: string,
    _environmentId: string,
    path: string,
  ) => queryFor(path),
}));

vi.mock("@/hooks/queries/host-file-preview-query", () => ({
  useHostFilePreview: () => queries.otherKey,
}));

vi.mock("@/hooks/useLocalFileLinkOpener", () => ({
  useLocalFileLinkOpener: () => ({ openLink: () => false }),
  useThreadFileLinkOpener: () => ({ openLink: () => false }),
}));

function clickOpenInEditor() {
  fireEvent.click(screen.getByRole("button", { name: /^Open in editor/u }));
}

const OUTSIDE_PATH = "/home/me/elsewhere/notes.txt";

function renderThreadHost(
  activePath: string,
  onOpenInEditor: (path: string, confirmedFile: boolean) => void,
) {
  return (
    <HostFilePreviewTabContent
      activePath={activePath}
      copyPath={activePath}
      environmentId="env_1"
      isPanelOpen
      lineRange={null}
      onOpenInEditor={onOpenInEditor}
      threadId="thr_1"
    />
  );
}

describe("secondary-panel open in editor confirmation", () => {
  afterEach(() => {
    cleanup();
    queries.byPath.clear();
    queries.otherKey = null;
  });

  it("confirms a thread-host text file loaded outside the workspace", () => {
    queries.byPath.set(OUTSIDE_PATH, loaded(OUTSIDE_PATH));
    const onOpenInEditor = vi.fn();
    render(renderThreadHost(OUTSIDE_PATH, onOpenInEditor));
    clickOpenInEditor();
    expect(onOpenInEditor).toHaveBeenCalledWith(OUTSIDE_PATH, true);
  });

  it("confirms a project text file it loaded", () => {
    queries.byPath.set("docs/readme.txt", loaded("docs/readme.txt"));
    const onOpenInEditor = vi.fn();
    render(
      <ProjectFilePreviewTabContent
        activePath="docs/readme.txt"
        environmentId={null}
        hostId="host_remote"
        isPanelOpen
        lineRange={null}
        onOpenInEditor={onOpenInEditor}
        projectId="proj_1"
        rootPath="/workspace"
      />,
    );
    clickOpenInEditor();
    expect(onOpenInEditor).toHaveBeenCalledWith("docs/readme.txt", true);
  });

  it("stays unconfirmed when its own query failed, whatever another key holds", () => {
    queries.otherKey = loaded(OUTSIDE_PATH);
    queries.byPath.set(OUTSIDE_PATH, {
      data: undefined,
      error: new Error("Is a directory"),
      isFetching: false,
      isLoading: false,
      refetch: vi.fn(),
    });
    const onOpenInEditor = vi.fn();
    render(renderThreadHost(OUTSIDE_PATH, onOpenInEditor));
    clickOpenInEditor();
    expect(onOpenInEditor).toHaveBeenCalledWith(OUTSIDE_PATH, false);
  });

  it("drops the confirmation when the tab moves to a path that has not loaded", () => {
    queries.byPath.set(OUTSIDE_PATH, loaded(OUTSIDE_PATH));
    const onOpenInEditor = vi.fn();
    const view = render(renderThreadHost(OUTSIDE_PATH, onOpenInEditor));
    view.rerender(renderThreadHost("/home/me/elsewhere/apps", onOpenInEditor));
    clickOpenInEditor();
    expect(onOpenInEditor).toHaveBeenLastCalledWith(
      "/home/me/elsewhere/apps",
      false,
    );
  });
});
