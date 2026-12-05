import { scopeThreadRef } from "~/model/environment";
import { ThreadId } from "@bb-box/agents-shared/types";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  openDiffFilePrimaryAction,
  resolveDiffPathForWorkspace,
} from "./diffFileActions";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";

const THREAD_REF = scopeThreadRef(ThreadId.make("thread-1"));

describe("openDiffFilePrimaryAction", () => {
  beforeEach(() => {
    useRightPanelStore.setState({
      byThreadKey: {},
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("opens diff files in the thread file viewer", () => {
    openDiffFilePrimaryAction({
      threadRef: THREAD_REF,
      filePath: "apps/web/src/components/DiffPanel.tsx",
      activeCwd: "/repo/project",
    });

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        THREAD_REF,
      ),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "file:apps/web/src/components/DiffPanel.tsx",
    });
  });

  it("opens repository-relative diff files from a nested project", () => {
    openDiffFilePrimaryAction({
      threadRef: THREAD_REF,
      filePath: "frontend/Dockerfile",
      activeCwd: "/repo/frontend",
      repositoryRoot: "/repo",
    });

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        THREAD_REF,
      ),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "file:Dockerfile",
    });
  });

  it("preserves repository-relative paths in a separate worktree", () => {
    expect(
      resolveDiffPathForWorkspace({
        filePath: "frontend/Dockerfile",
        workspaceRoot: "/worktrees/feature",
        repositoryRoot: "/repo",
      }),
    ).toBe("frontend/Dockerfile");
  });

  it("handles Windows roots and mixed diff separators", () => {
    expect(
      resolveDiffPathForWorkspace({
        filePath: "Frontend/src\\index.ts",
        workspaceRoot: "C:\\repo\\frontend",
        repositoryRoot: "C:\\repo",
      }),
    ).toBe("src/index.ts");
  });

  it.each([
    { workspaceRoot: "/frontend", repositoryRoot: "/" },
    { workspaceRoot: "C:\\frontend", repositoryRoot: "C:\\" },
  ])(
    "handles filesystem roots: $repositoryRoot",
    ({ workspaceRoot, repositoryRoot }) => {
      expect(
        resolveDiffPathForWorkspace({
          filePath: "frontend/index.ts",
          workspaceRoot,
          repositoryRoot,
        }),
      ).toBe("index.ts");
    },
  );

  it.each([
    "backend/server.ts",
    "frontend2/app.ts",
    "frontend/../secret.ts",
    "C:secret.ts",
  ])("does not open an out-of-project diff path: %s", (filePath) => {
    openDiffFilePrimaryAction({
      threadRef: THREAD_REF,
      filePath,
      activeCwd: "/repo/frontend",
      repositoryRoot: "/repo",
    });

    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        THREAD_REF,
      ),
    ).toMatchObject({ isOpen: false });
  });
});
