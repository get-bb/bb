import {
  AuthFilesystemReadScope,
  EnvironmentId,
  ThreadId,
  type AuthSessionState,
} from "@bb-box/agents-shared/types";
import { AsyncResult } from "effect/reactivity";
import { mediaFileReference } from "~/model/mediaReference";
import { createElement, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const state = vi.hoisted(() => ({
  sessions: new Map<
    string,
    Pick<AuthSessionState, "authenticated" | "scopes">
  >(),
  mint: vi.fn(),
  download: vi.fn(),
  png: vi.fn(),
  showMenu: vi.fn(),
  openFile: vi.fn(),
  clipboard: vi.fn(),
  copyText: vi.fn(),
  menuFinished: null as (() => void) | null,
  // agents: these tests are of the page outside bb box's frame unless one says it is in it.
  inFrame: false,
  saveByLink: vi.fn(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: <A,>(callback: A) => callback,
  useRef: <A,>(current: A) => ({ current }),
  useState: <A,>(initial: A) => [initial, () => {}],
}));
vi.mock("../../hooks/useCopyToClipboard", () => ({
  writeTextToClipboard: state.copyText,
}));
vi.mock("../../localApi", () => ({
  readLocalApi: () => ({ contextMenu: { show: state.showMenu } }),
}));
vi.mock("../../state/pages", () => ({ pageLink: {} }));
vi.mock("../../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => state.mint,
}));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: "media-environment" },
  readPreparedConnection: () => ({ httpBaseUrl: "https://host.test" }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (environmentId: string) => ({
    data: state.sessions.get(environmentId) ?? null,
    error: null,
  }),
}));
vi.mock("../../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (environmentId: string) => {
      const session = state.sessions.get(environmentId);
      return session === undefined
        ? AsyncResult.initial()
        : AsyncResult.success(session);
    },
  },
}));
vi.mock("./mediaContent", () => ({
  downloadMedia: state.download,
  readMediaPng: state.png,
}));
vi.mock("@astryxdesign/core/Tooltip", () => ({ Tooltip: "Tooltip" }));
vi.mock("~/frame", () => ({
  inFrame: () => state.inFrame,
  saveByLink: state.saveByLink,
}));
vi.mock("~/toasts", () => ({
  stackedThreadToast: <A,>(toast: A) => toast,
  toastManager: {
    add: (toast: { type: string }) => {
      if (toast.type !== "loading") state.menuFinished?.();
      return "toast";
    },
    update: () => state.menuFinished?.(),
  },
}));

import {
  MediaActions,
  useMediaActions,
  type MediaActionSource,
} from "./MediaActions";

const environmentId = EnvironmentId.make("media-environment");
const threadId = ThreadId.make("media-thread");
const granted: Pick<AuthSessionState, "authenticated" | "scopes"> = {
  authenticated: true,
  scopes: [AuthFilesystemReadScope],
};
const denied: Pick<AuthSessionState, "authenticated" | "scopes"> = {
  authenticated: true,
  scopes: [],
};

function hostSource(
  _tag: "workspace-file" | "media-file" = "media-file",
): MediaActionSource {
  return {
    kind: "image",
    name: "image.png",
    src: null,
    asset: { resource: { _tag, threadId, path: "/repo/image.png" } },
    reference: {
      kind: "file",
      path: "/repo/image.png",
      relativePath: "image.png",
    },
    onOpenFile: state.openFile,
  };
}

function openMenu(source: MediaActionSource) {
  const find = (node: ReactNode): ((event: unknown) => void) | undefined => {
    if (Array.isArray(node))
      return node.map(find).find((handler) => handler !== undefined);
    if (
      !isValidElement<{
        children?: ReactNode;
        onContextMenu?: (event: unknown) => void;
      }>(node)
    )
      return undefined;
    return node.props.onContextMenu ?? find(node.props.children);
  };
  const handler = find(
    MediaActions({ source, children: createElement("img") }),
  );
  if (!handler) throw new Error("Media menu handler missing");
  handler({
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() {},
    currentTarget: { getBoundingClientRect: () => ({ left: 0, bottom: 0 }) },
    clientX: 1,
    clientY: 1,
  });
}

beforeEach(() => {
  state.sessions.clear();
  state.sessions.set(environmentId, denied);
  state.mint
    .mockReset()
    .mockResolvedValue(
      AsyncResult.success({ url: "/api/assets/image.png", expiresAt: 1 }),
    );
  state.download.mockReset().mockResolvedValue(undefined);
  state.png
    .mockReset()
    .mockResolvedValue(new Blob(["png"], { type: "image/png" }));
  state.showMenu.mockReset().mockResolvedValue(null);
  state.openFile.mockReset();
  state.copyText.mockReset().mockResolvedValue(true);
  state.menuFinished = null;
  state.inFrame = false;
  state.saveByLink.mockReset();
  class TestClipboardItem {
    constructor(readonly items: Record<string, Promise<Blob>>) {}
  }
  state.clipboard
    .mockReset()
    .mockImplementation(async (items: TestClipboardItem[]) => {
      await Promise.all(items.flatMap((item) => Object.values(item.items)));
    });
  vi.stubGlobal("ClipboardItem", TestClipboardItem);
  vi.stubGlobal("navigator", { clipboard: { write: state.clipboard } });
});

afterEach(() => vi.unstubAllGlobals());

it.each([
  [
    "image",
    "C:/repo/assets/shot.png",
    "C:/repo",
    String.raw`C:\repo\assets\shot.png`,
    String.raw`assets\shot.png`,
  ],
  [
    "video",
    String.raw`\\server\share\repo/assets/clip.mp4`,
    String.raw`\\server\share\repo`,
    String.raw`\\server\share\repo\assets\clip.mp4`,
    String.raw`assets\clip.mp4`,
  ],
] as const)(
  "copies full and relative paths for %s %s",
  async (kind, path, root, full, relative) => {
    const source: MediaActionSource = {
      ...hostSource(),
      kind,
      reference: mediaFileReference(path, root),
    };
    for (const [action, expected] of [
      ["copy-full-path", full],
      ["copy-relative-path", relative],
    ] as const) {
      const completed = deferred<void>();
      state.menuFinished = () => completed.resolve();
      state.showMenu.mockResolvedValue(action);
      openMenu(source);
      await completed.promise;
      expect(state.copyText).toHaveBeenLastCalledWith(expected, "file path");
    }
    expect(state.mint).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
  },
);

it("preserves media URLs when copying", async () => {
  const url = "https://cdn.test/assets/clip.mp4?path=C:/repo/media";
  const completed = deferred<void>();
  state.menuFinished = () => completed.resolve();
  state.showMenu.mockResolvedValue("copy-url");
  openMenu({
    ...hostSource(),
    kind: "video",
    src: url,
    reference: { kind: "url", url },
  });
  await completed.promise;
  expect(state.copyText).toHaveBeenCalledWith(url, "URL");
  expect(state.mint).not.toHaveBeenCalled();
});

it.each(["workspace-file", "media-file"] as const)(
  "waits for the %s grant before enabling host menu actions",
  (_tag) => {
    for (const [session, disabled] of [
      [null, true],
      [granted, false],
      [denied, true],
    ] as const) {
      if (session === null) state.sessions.delete(environmentId);
      else state.sessions.set(environmentId, session);
      openMenu(hostSource(_tag));

      const items = state.showMenu.mock.lastCall![0];
      expect(items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "save", disabled }),
          expect.objectContaining({ id: "copy-image", disabled }),
          expect.objectContaining({ id: "open-file", disabled }),
        ]),
      );
      expect(items).toContainEqual({
        id: "copy-full-path",
        label: "Copy full path",
      });
    }
    expect(state.mint).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
  },
);

it("keeps nonhost menu actions available with pending or denied host grants", () => {
  const sources: MediaActionSource[] = [
    { kind: "image", name: "image.png", src: "https://cdn.test/image.png" },
    { kind: "image", name: "image.png", src: "blob:local-image" },
    {
      kind: "image",
      name: "image.png",
      src: null,
      asset: { resource: { _tag: "attachment", attachmentId: "upload" } },
    },
  ];
  for (const session of [null, denied]) {
    if (session === null) state.sessions.delete(environmentId);
    else state.sessions.set(environmentId, session);
    for (const source of sources) {
      openMenu(source);
      expect(state.showMenu.mock.lastCall![0]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "save", disabled: false }),
          expect.objectContaining({ id: "copy-image", disabled: false }),
        ]),
      );
    }
  }
});

it.each(["workspace-file", "media-file"] as const)(
  "disables denied %s byte actions and prevents imperative requests",
  async (_tag) => {
    const source = hostSource(_tag);
    openMenu(source);
    expect(state.showMenu).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: "save", disabled: true }),
        expect.objectContaining({ id: "copy-image", disabled: true }),
        expect.objectContaining({ id: "open-file", disabled: true }),
      ]),
      { x: 1, y: 1 },
    );
    await expect(useMediaActions(source).save()).rejects.toThrow(
      "cannot read host files",
    );
    await expect(useMediaActions(source).copyImage()).rejects.toThrow(
      "cannot read host files",
    );
    expect(state.mint).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
    expect(state.clipboard).not.toHaveBeenCalled();
  },
);

it.each(["save", "copy-image", "open-file"])(
  "rechecks access when %s is selected from an already open native menu",
  async (action) => {
    state.sessions.set(environmentId, granted);
    const choice = deferred<string>();
    const completed = deferred<void>();
    state.showMenu.mockReturnValue(choice.promise);
    state.menuFinished = () => completed.resolve();
    state.openFile.mockImplementation(() => completed.resolve());
    openMenu(hostSource());

    state.sessions.set(environmentId, denied);
    choice.resolve(action);
    await completed.promise;

    expect(state.mint).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
    expect(state.clipboard).not.toHaveBeenCalled();
    expect(state.openFile).not.toHaveBeenCalled();
  },
);

it("reenables the menu and a retained action when file access is gained", async () => {
  const actions = useMediaActions(hostSource());
  state.sessions.set(environmentId, granted);
  openMenu(hostSource());

  await actions.save();

  expect(state.download).toHaveBeenCalledOnce();
  expect(state.showMenu).toHaveBeenCalledWith(
    expect.arrayContaining([
      expect.objectContaining({ id: "save", disabled: false }),
    ]),
    expect.anything(),
  );
});

it("stops before downloading if access is revoked while minting the URL", async () => {
  state.sessions.set(environmentId, granted);
  state.mint.mockImplementation(async () => {
    state.sessions.set(environmentId, denied);
    return AsyncResult.success({ url: "/api/assets/image.png", expiresAt: 1 });
  });

  await expect(useMediaActions(hostSource()).save()).rejects.toThrow(
    "cannot read host files",
  );

  expect(state.download).not.toHaveBeenCalled();
});

it("lets the server authorize an explicit action before the grant resolves", async () => {
  state.sessions.delete(environmentId);

  await useMediaActions(hostSource()).save();

  expect(state.mint).toHaveBeenCalledOnce();
  expect(state.download).toHaveBeenCalledOnce();
});

it("saves uploaded attachments without filesystem access", async () => {
  await useMediaActions({
    kind: "image",
    name: "image.png",
    src: null,
    asset: { resource: { _tag: "attachment", attachmentId: "upload" } },
  }).save();

  expect(state.mint).toHaveBeenCalledOnce();
  expect(state.download).toHaveBeenCalledOnce();
});

it.each(["https://cdn.test/image.png", "blob:local-image"])(
  "saves direct media without a host grant: %s",
  async (src) => {
    await useMediaActions({ kind: "image", name: "image.png", src }).save();

    expect(state.mint).not.toHaveBeenCalled();
    expect(state.download).toHaveBeenCalledWith(src, "image.png");
  },
);

// agents: in bb box's frame a picture is saved by a link to save, which a message's picture and
// an upload not yet sent have; a `blob:` address of its bytes Firefox and WebKit would load as a
// frame the shell refuses.
const messagePicture = "img0-12-media-threadm1";
const UPLOAD = `u${"ab".repeat(16)}`;

it("in the frame, saves a message's picture and an upload by their links to save", async () => {
  state.inFrame = true;
  for (const attachmentId of [messagePicture, UPLOAD]) {
    await useMediaActions({
      kind: "image",
      name: "image.png",
      src: "https://host.test/shown.png",
      asset: { resource: { _tag: "attachment", attachmentId } },
    }).save();
  }
  expect(state.mint.mock.calls.map(([{ resource }]) => resource)).toEqual([
    {
      _tag: "attachment",
      attachmentId: messagePicture,
      disposition: "attachment",
    },
    { _tag: "attachment", attachmentId: UPLOAD, disposition: "attachment" },
  ]);
  expect(state.saveByLink.mock.calls).toEqual([
    ["https://host.test/api/assets/image.png"],
    ["https://host.test/api/assets/image.png"],
  ]);
  expect(state.download).not.toHaveBeenCalled();
});

it("in the frame, offers no Save for what has no link to save: a machine's picture, a file a thread keeps, an address", async () => {
  state.inFrame = true;
  state.sessions.set(environmentId, granted);
  const offered = async (source: MediaActionSource) => {
    const finished = new Promise<void>((resolve) => {
      state.menuFinished = resolve;
    });
    state.showMenu.mockClear().mockResolvedValue(null);
    openMenu(source);
    await vi.waitFor(() => expect(state.showMenu).toHaveBeenCalled());
    state.menuFinished = null;
    void finished;
    return (state.showMenu.mock.calls[0]![0] as { id: string }[]).map(
      (item) => item.id,
    );
  };
  const file = `u${"cd".repeat(16)}-media-thread`;
  for (const source of [
    hostSource(),
    {
      kind: "video",
      name: "clip.mp4",
      src: null,
      asset: { resource: { _tag: "attachment", attachmentId: file } },
    },
    { kind: "image", name: "image.png", src: "https://cdn.test/image.png" },
  ] satisfies MediaActionSource[])
    expect(await offered(source)).not.toContain("save");
  expect(
    await offered({
      kind: "image",
      name: "image.png",
      src: null,
      asset: { resource: { _tag: "attachment", attachmentId: messagePicture } },
    }),
  ).toContain("save");
});
