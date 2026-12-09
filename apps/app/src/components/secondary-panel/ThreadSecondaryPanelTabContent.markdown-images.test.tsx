// @vitest-environment jsdom

import type { ReactElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostFilePreviewTabContent,
  HostScopedFilePreviewTabContent,
  ProjectFilePreviewTabContent,
  ThreadStorageFilePreviewTabContent,
  WorkspaceFilePreviewTabContent,
} from "./ThreadSecondaryPanelTabContent";
import type { FilePreview, TextFilePreview } from "@bb/client-core";

const projectPreviewQuery = vi.hoisted(() =>
  vi.fn<
    (
      _projectId: string,
      path: string,
    ) => Pick<
      UseQueryResult<FilePreview>,
      "data" | "error" | "isFetching" | "isLoading" | "refetch"
    >
  >(),
);

function markdownPreview(
  path: string,
  url = `/content/${path}`,
): TextFilePreview {
  return {
    kind: "text",
    content: [
      "![absolute](/workspace/generated.png)",
      "![relative](images/chart.png)",
      "![escape](../../outside.png)",
    ].join("\n\n"),
    mimeType: "text/markdown",
    name: path.split("/").at(-1),
    path,
    url,
  };
}

function previewQuery(path: string, url?: string) {
  return {
    data: markdownPreview(path, url),
    error: null,
    isFetching: false,
    isLoading: false,
    refetch: vi.fn(),
  };
}

vi.mock("@/hooks/queries/environment-queries", () => ({
  useEnvironment: () => ({
    data: { path: "/workspace", projectId: "proj_preview" },
  }),
}));

vi.mock("@/hooks/queries/file-preview-queries", () => ({
  useEnvironmentFilePreview: (_environmentId: string, path: string) =>
    previewQuery(path),
  useProjectFilePreview: projectPreviewQuery.mockImplementation(
    (_projectId, path) => previewQuery(path),
  ),
  useThreadHostFilePreview: (
    _threadId: string,
    _environmentId: string,
    path: string,
  ) => previewQuery(path),
  useThreadStorageFilePreview: (_threadId: string, path: string) =>
    previewQuery(path),
}));

vi.mock("@/hooks/queries/thread-panel-queries", () => ({
  useThreadStorageLocation: () => ({ data: undefined }),
}));

vi.mock("@/hooks/useLocalFileLinkOpener", () => ({
  useLocalFileLinkOpener: () => ({ openLink: () => false }),
  useThreadFileLinkOpener: () => ({ openLink: () => false }),
}));

vi.mock("@/hooks/queries/host-file-preview-query", () => ({
  useHostFilePreview: (_hostId: string, path: string) =>
    previewQuery(
      path,
      "/api/v1/hosts/host_preview/files/workspace/docs/readme.md",
    ),
}));

function renderImageSources(element: ReactElement): Map<string, string> {
  const sources = new Map<string, string>();
  for (const [tag] of renderToStaticMarkup(element).matchAll(
    /<img\b[^>]*>/gu,
  )) {
    const alt = /\balt="([^"]*)"/u.exec(tag)?.[1];
    const src = /\bsrc="([^"]*)"/u.exec(tag)?.[1];
    if (alt !== undefined && src !== undefined) sources.set(alt, src);
  }
  return sources;
}

describe("secondary-panel Markdown image routing", () => {
  afterEach(() => cleanup());

  it("reloads a local Markdown image only after a preview refetch finds it changed", async () => {
    const preview = markdownPreview("docs/readme.md");
    preview.content += "\n\n![remote](https://example.com/chart.png)";
    let latest: FilePreview = preview;
    let chartTag = '"file-1"';
    const checkedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init: RequestInit) => {
        expect(init.method).toBe("HEAD");
        checkedUrls.push(input);
        return new Response(null, {
          headers: { etag: input.endsWith("chart.png") ? chartTag : '"x"' },
        });
      }),
    );
    const queryClient = new QueryClient();
    projectPreviewQuery.mockImplementation(() =>
      useQuery<FilePreview>({
        queryKey: ["image-refresh"],
        queryFn: async () => latest,
        initialData: preview,
        initialDataUpdatedAt: 1,
        staleTime: Infinity,
      }),
    );
    try {
      render(
        <QueryClientProvider client={queryClient}>
          <ProjectFilePreviewTabContent
            activePath="docs/readme.md"
            environmentId={null}
            hostId="host_preview"
            isPanelOpen
            lineRange={null}
            projectId="proj_preview"
            rootPath="/workspace"
          />
        </QueryClientProvider>,
      );
      const imageSource = () =>
        screen.getByRole("img", { name: "relative" }).getAttribute("src");
      const chartChecks = () =>
        checkedUrls.filter((url) => url.endsWith("chart.png")).length;
      const initialSource = imageSource();
      await waitFor(() => expect(chartChecks()).toBe(1));

      latest = { ...preview, content: `${preview.content}\n\nEdited` };
      await queryClient.invalidateQueries({ queryKey: ["image-refresh"] });
      await screen.findByText("Edited");
      await waitFor(() => expect(chartChecks()).toBe(2));
      expect(imageSource()).toBe(initialSource);

      chartTag = '"file-2"';
      await queryClient.invalidateQueries({ queryKey: ["image-refresh"] });
      await waitFor(() =>
        expect(imageSource()).toBe(`${initialSource}?v=file-2`),
      );

      chartTag = '"file-3"';
      fireEvent.click(screen.getByRole("button", { name: "Refresh file" }));
      await waitFor(() =>
        expect(imageSource()).toBe(`${initialSource}?v=file-3`),
      );

      expect(
        screen.getByRole("img", { name: "remote" }).getAttribute("src"),
      ).toBe("https://example.com/chart.png");
      expect(checkedUrls).not.toContain("https://example.com/chart.png");
    } finally {
      vi.unstubAllGlobals();
      queryClient.clear();
      projectPreviewQuery.mockImplementation((_projectId, path) =>
        previewQuery(path),
      );
    }
  });

  it("routes workspace images when the preview caller supplies no routing", () => {
    const imageSrc = renderImageSources(
      <WorkspaceFilePreviewTabContent
        activePath="docs/readme.md"
        environmentId="env_preview"
        isPanelOpen
        lineRange={null}
        source={{ kind: "working-tree" }}
        threadId="thr_preview"
      />,
    );

    expect(imageSrc.get("absolute")).toBe(
      "/api/v1/threads/thr_preview/host-files/workspace/generated.png",
    );
    expect(imageSrc.get("relative")).toBe(
      "/api/v1/environments/env_preview/files/docs/images/chart.png",
    );
    expect(imageSrc.get("escape")).toBe("../../outside.png");
  });

  it("routes project images through the selected project source", () => {
    const imageSrc = renderImageSources(
      <ProjectFilePreviewTabContent
        activePath="docs/readme.md"
        environmentId={null}
        hostId="host_preview"
        isPanelOpen
        lineRange={null}
        projectId="proj_preview"
        rootPath="/workspace"
      />,
    );

    expect(imageSrc.get("absolute")).toBe(
      "/api/v1/projects/proj_preview/hosts/host_preview/files/generated.png",
    );
    expect(imageSrc.get("relative")).toBe(
      "/api/v1/projects/proj_preview/hosts/host_preview/files/docs/images/chart.png",
    );
    expect(imageSrc.get("escape")).toBe("../../outside.png");
  });

  it("routes thread host-file images through the host content endpoint", () => {
    const imageSrc = renderImageSources(
      <HostFilePreviewTabContent
        activePath="/workspace/docs/readme.md"
        copyPath="/workspace/docs/readme.md"
        environmentId="env_preview"
        isPanelOpen
        lineRange={null}
        threadId="thr_preview"
      />,
    );

    expect(imageSrc.get("absolute")).toBe(
      "/api/v1/threads/thr_preview/host-files/workspace/generated.png",
    );
    expect(imageSrc.get("relative")).toBe(
      "/api/v1/threads/thr_preview/host-files/workspace/docs/images/chart.png",
    );
    expect(imageSrc.get("escape")).toBe("../../outside.png");
  });

  it("confines host-scoped relative images to the previewed folder", () => {
    const imageSrc = renderImageSources(
      <HostScopedFilePreviewTabContent
        activePath="/workspace/docs/readme.md"
        hostId="host_preview"
        isPanelOpen
        lineRange={null}
      />,
    );

    expect(imageSrc.get("absolute")).toBe("/workspace/generated.png");
    expect(imageSrc.get("relative")).toBe(
      "/api/v1/hosts/host_preview/files/workspace/docs/images/chart.png",
    );
    expect(imageSrc.get("escape")).toBe("../../outside.png");
  });

  it("routes thread-storage images when the preview caller supplies no routing", () => {
    const imageSrc = renderImageSources(
      <ThreadStorageFilePreviewTabContent
        activePath="docs/readme.md"
        isPanelOpen
        lineRange={null}
        threadId="thr_preview"
      />,
    );

    expect(imageSrc.get("absolute")).toBe(
      "/api/v1/threads/thr_preview/host-files/workspace/generated.png",
    );
    expect(imageSrc.get("relative")).toBe(
      "/api/v1/threads/thr_preview/thread-storage/files/docs/images/chart.png",
    );
    expect(imageSrc.get("escape")).toBe("../../outside.png");
  });
});
