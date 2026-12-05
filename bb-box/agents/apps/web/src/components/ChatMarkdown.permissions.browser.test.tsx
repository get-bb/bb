import {
  AuthOrchestrationOperateScope,
  ProjectId,
  ThreadId,
  type AuthEnvironmentScope,
  type EditorId,
  type ThreadLinkedPullRequest,
} from "@bb-box/agents-shared/types";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { useRightPanelStore } from "../rightPanelStore";

const state = vi.hoisted(() => ({
  allowed: true,
  listeners: new Set<() => void>(),
  openEditor: vi.fn(),
  updateMetadata: vi.fn(),
  search: vi.fn(),
  choose: vi.fn(),
  openFile: vi.fn(),
  openExternal: vi.fn(),
  copy: vi.fn(),
  linkedPullRequest: null as ThreadLinkedPullRequest | null,
}));

vi.mock(import("../state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: (() => state.search) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => {
  const { linkPullRequest, unlinkPullRequest } =
    await import("../state/pullRequestLinks");
  return {
    ...(await original()),
    useAtomCommand: ((command: unknown) =>
      command === linkPullRequest || command === unlinkPullRequest
        ? state.updateMetadata
        : state.openEditor) as never,
  };
});
vi.mock(import("../state/session"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const readEnvironmentScope = (scope: AuthEnvironmentScope) =>
    scope !== AuthOrchestrationOperateScope || state.allowed;
  return {
    ...(await original()),
    readEnvironmentScope,
    useEnvironmentScope: (scope: AuthEnvironmentScope) =>
      useSyncExternalStore(
        (listener) => {
          state.listeners.add(listener);
          return () => state.listeners.delete(listener);
        },
        () => readEnvironmentScope(scope),
      ),
  };
});
// Atoms derived from the server config run in the real registry over this config.
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentServerConfigAtom: Atom.make(() => serverConfig) as never,
  };
});
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: (() => ({
    pullRequests: state.linkedPullRequest
      ? [
          {
            host: "github.com",
            owner: state.linkedPullRequest.repository.split("/")[0],
            repo: state.linkedPullRequest.repository.split("/")[1],
            number: state.linkedPullRequest.number,
            url: state.linkedPullRequest.url,
            trackedBy: "user",
          },
        ]
      : [],
  })) as never,
  useProject: (() => ({ id: "scratch" })) as never,
}));
vi.mock(import("../hooks/useLocalStorage"), async (original) => ({
  ...(await original()),
  useLocalStorage: (() => ["vscode", vi.fn()]) as never,
  getLocalStorageItem: (() => "vscode") as never,
}));
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () =>
    ({
      contextMenu: { show: state.choose },
      shell: { openExternal: state.openExternal },
    }) as never,
}));
vi.mock(import("~/lib/openPullRequestLink"), async (original) => ({
  ...(await original()),
  findProjectForChangeRequest: ((projects: readonly { id: ProjectId }[]) =>
    projects[0]) as never,
  matchesLinkedPullRequestUrl: (
    candidate: ThreadLinkedPullRequest,
    href: string,
  ) => candidate.url === href,
  parseChangeRequestUrl: ((href: string) =>
    href === linkedPullRequest.url
      ? {
          host: "github.com",
          repository: linkedPullRequest.repository,
          number: linkedPullRequest.number,
        }
      : null) as never,
}));

import ChatMarkdown from "./ChatMarkdown";

const threadRef = {
  threadId: ThreadId.make("thread"),
};
const linkedPullRequest: ThreadLinkedPullRequest = {
  repository: "example/repo",
  number: 42,
  url: "https://github.com/example/repo/pull/42",
};
const serverConfig = {
  availableEditors: ["vscode", "file-manager"] as readonly EditorId[],
  shellRevealInFileManager: true,
  shellRevealInFileManagerKind: "xdg-open",
  environment: { platform: { os: "linux" }, capabilities: {} },
};

function setup() {
  using stack = new DisposableStack();
  state.allowed = true;
  state.listeners.clear();
  state.linkedPullRequest = null;
  state.openEditor
    .mockReset()
    .mockResolvedValue(AsyncResult.success(undefined));
  state.updateMetadata
    .mockReset()
    .mockResolvedValue(AsyncResult.success(undefined));
  state.search
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ entries: [] }));
  state.choose.mockReset().mockResolvedValue(null);
  state.openFile.mockReset();
  state.openExternal.mockReset().mockResolvedValue(undefined);
  state.copy.mockReset().mockResolvedValue(undefined);
  const { openFile } = useRightPanelStore.getState();
  useRightPanelStore.setState({ openFile: state.openFile });
  stack.defer(() => useRightPanelStore.setState({ openFile }));
  stack.use(
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(state.copy),
  );
  stack.use(
    vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      const item = items[0]!;
      await state.copy(await (await item.getType("text/plain")).text());
    }),
  );
  return stack.move();
}

async function renderMarkdown(text: string) {
  const screen = await render(
    <ChatMarkdown cwd="/work" threadRef={threadRef} text={text} />,
  );
  const anchor = () => screen.container.querySelector("a")!;
  return Object.assign(screen, {
    anchor,
    openContextMenu: () =>
      act(async () => {
        anchor().dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 10,
            clientY: 10,
          }),
        );
      }),
  });
}

function offeredActions() {
  return state.choose.mock.lastCall![0].map((item: { id: string }) => item.id);
}

async function setAllowed(allowed: boolean) {
  await act(async () => {
    state.allowed = allowed;
    for (const listener of state.listeners) listener();
  });
}

it("starts copying before the nested-file lookup finishes", async () => {
  using _setup = setup();
  let finishLookup: () => void = () => {
    throw new Error("Lookup not started");
  };
  state.search.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishLookup = () =>
          resolve(
            AsyncResult.success({
              entries: [{ path: "src/readme.md", kind: "file" }],
            }),
          );
      }),
  );
  state.choose.mockResolvedValue("copy-full");
  await using screen = await renderMarkdown("`readme.md:10:2`");
  await screen.openContextMenu();
  expect(navigator.clipboard.write).toHaveBeenCalledOnce();
  expect(state.copy).not.toHaveBeenCalled();
  await act(async () => finishLookup());
  await vi.waitFor(() =>
    expect(state.copy).toHaveBeenCalledWith("/work/src/readme.md:10:2"),
  );
});

it.each([false, true])(
  "keeps PR links usable without offering metadata edits (linked=%s)",
  async (linked) => {
    using _setup = setup();
    state.allowed = false;
    state.linkedPullRequest = linked ? linkedPullRequest : null;
    state.choose.mockResolvedValue("open-external");
    await using screen = await renderMarkdown(
      `[Review](${linkedPullRequest.url})`,
    );
    await screen.openContextMenu();
    expect(offeredActions()).toEqual(["open-external", "copy-link"]);
    await vi.waitFor(() =>
      expect(state.openExternal).toHaveBeenCalledWith(linkedPullRequest.url),
    );
    expect(state.updateMetadata).not.toHaveBeenCalled();
  },
);

it.each(["link-to-thread", "unlink-from-thread"])(
  "rechecks %s after a native context menu returns",
  async (action) => {
    using _setup = setup();
    state.linkedPullRequest =
      action === "unlink-from-thread" ? linkedPullRequest : null;
    let choose: (action: string) => void = () => {
      throw new Error("Menu not opened");
    };
    state.choose.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          choose = resolve;
        }),
    );
    await using screen = await renderMarkdown(
      `[Review](${linkedPullRequest.url})`,
    );
    await screen.openContextMenu();
    expect(offeredActions()).toContain(action);
    await act(async () => {
      state.allowed = false;
      choose(action);
    });
    expect(state.updateMetadata).not.toHaveBeenCalled();

    await setAllowed(true);
    state.choose.mockResolvedValue(action);
    await screen.openContextMenu();
    await vi.waitFor(() =>
      expect(state.updateMetadata).toHaveBeenCalledExactlyOnceWith(
        action === "link-to-thread"
          ? { threadId: threadRef.threadId, url: linkedPullRequest.url }
          : {
              threadId: threadRef.threadId,
              host: "github.com",
              repository: linkedPullRequest.repository,
              number: linkedPullRequest.number,
            },
      ),
    );
  },
);
