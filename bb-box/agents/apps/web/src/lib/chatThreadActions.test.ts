import { describe, expect, it, vi } from "vite-plus/test";
import {
  hasExplicitComposerModel,
  resolveNewDraftStartFromOrigin,
  resolveNewThreadModelOverride,
  startNewThreadFromContext,
  type ChatThreadActionContext,
} from "./chatThreadActions";
import type { ModelChoice } from "../models";

const PROJECT_DEFAULT_SELECTION: ModelChoice = { model: "project-default" };
const CARRIED_SELECTION: ModelChoice = {
  model: "carried-model",
  thinking: "high",
};

function createContext(
  overrides: Partial<ChatThreadActionContext> = {},
): ChatThreadActionContext {
  return {
    hasProject: true,
    handleNewThread: async () => {},
    ...overrides,
  };
}

describe("chatThreadActions", () => {
  it("only treats a stored model marked explicit as an explicit pick", () => {
    const draft = { model: PROJECT_DEFAULT_SELECTION, modelExplicit: true };

    expect(hasExplicitComposerModel(draft)).toBe(true);
    expect(hasExplicitComposerModel({ ...draft, modelExplicit: false })).toBe(
      false,
    );
    expect(hasExplicitComposerModel({ ...draft, model: null })).toBe(false);
  });

  it("does not carry a non-explicit model from the destination draft back into itself", () => {
    expect(
      resolveNewThreadModelOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-a",
      }),
    ).toBeNull();
  });

  it("still carries models between different threads when the project has no default", () => {
    expect(
      resolveNewThreadModelOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-b",
      }),
    ).toEqual(CARRIED_SELECTION);
  });

  it("keeps the project default above any carried selection", () => {
    expect(
      resolveNewThreadModelOverride({
        projectDefaultSelection: PROJECT_DEFAULT_SELECTION,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-b",
      }),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
  });

  it("only applies the start-from-origin default to new worktree drafts", () => {
    expect(
      resolveNewDraftStartFromOrigin({
        envMode: "worktree",
        newWorktreesStartFromOrigin: true,
      }),
    ).toBe(true);
    expect(
      resolveNewDraftStartFromOrigin({
        envMode: "local",
        newWorktreesStartFromOrigin: true,
      }),
    ).toBe(false);
  });

  it("inherits only the project from context, never branch or worktree state", async () => {
    const handleNewThread = vi.fn<ChatThreadActionContext["handleNewThread"]>(
      async () => {},
    );

    const didStart = await startNewThreadFromContext(
      createContext({ hasProject: true, handleNewThread }),
    );

    expect(didStart).toBe(true);
    expect(handleNewThread).toHaveBeenCalledWith();
  });

  it("does not start a thread when there is no project context", async () => {
    const handleNewThread = vi.fn<ChatThreadActionContext["handleNewThread"]>(
      async () => {},
    );

    const didStart = await startNewThreadFromContext(
      createContext({
        hasProject: false,
        handleNewThread,
      }),
    );

    expect(didStart).toBe(false);
    expect(handleNewThread).not.toHaveBeenCalled();
  });
});
