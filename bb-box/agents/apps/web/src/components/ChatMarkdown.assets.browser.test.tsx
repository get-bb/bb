import { RegistryContext } from "@effect/atom-react";
import { PageNotKeptError, type PageLink } from "@bb-box/agents-client/pages";
import { EnvironmentId, ThreadId } from "@bb-box/agents-shared/types";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const mint = vi.hoisted(() => vi.fn<() => Promise<PageLink>>());
// Keep the real query runner and registry: refreshes during waiting requests are skipped.
vi.mock(import("../state/pages"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const family = Atom.family((_key: string) =>
    Atom.make(
      Effect.tryPromise({
        try: () => mint(),
        catch: (error) =>
          error instanceof Error ? error : new Error(String(error)),
      }),
    ).pipe(Atom.keepAlive),
  );
  return {
    ...actual,
    pageLink: (target) => family(JSON.stringify(target)),
  };
});
vi.mock(import("../state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({
    canReadFiles: true,
    isPending: false,
    error: null,
  }),
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => false,
  useEnvironmentScope: () => false,
  readPreparedConnection: (() => ({
    label: "media-host",
    httpBaseUrl: "https://host.test",
  })) as never,
  usePreparedConnection: (() => ({
    label: "media-host",
    httpBaseUrl: "https://host.test",
  })) as never,
}));

import ChatMarkdown from "./ChatMarkdown";
import { toastManager } from "~/toasts";
import { resetImageSizeMemoryForTest } from "../lib/imageSizeMemory";

const imageUrl = (version: string) =>
  `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>#${version}`;
const assetResult = (version: string): PageLink => ({
  url: imageUrl(version),
  expiresAt: 1,
});

function setup() {
  mint.mockReset().mockResolvedValue(assetResult("updated"));
  const registry = AtomRegistry.make();
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function renderInRegistry(
  registry: AtomRegistry.AtomRegistry,
  ui: ReactNode,
) {
  const wrap = (node: ReactNode) => (
    <RegistryContext.Provider value={registry}>{node}</RegistryContext.Provider>
  );
  const screen = await render(wrap(ui));
  return Object.assign(screen, {
    update: (node: ReactNode) => screen.rerender(wrap(node)),
  });
}

it("opens host media through server authorization before the client grant loads", async () => {
  using env = setup();
  mint.mockResolvedValue({ url: "/api/assets/image.png", expiresAt: 1 });
  const expanded = deferred<unknown>();
  const onImageExpand = vi.fn(expanded.resolve);
  await using screen = await renderInRegistry(
    env.registry,
    <ChatMarkdown
      cwd="/repo"
      threadRef={{
        threadId: ThreadId.make("media-thread"),
      }}
      text="[Open image](/tmp/image.png)"
      onImageExpand={onImageExpand}
    />,
  );
  const link = screen.container.querySelector<HTMLAnchorElement>(
    'a[href="/tmp/image.png"]',
  );
  expect(link).not.toBeNull();
  await act(async () => link!.click());
  expect(await expanded.promise).toMatchObject({
    images: [
      expect.objectContaining({
        src: "https://host.test/api/assets/image.png",
      }),
    ],
  });
});

const threadRef = {
  environmentId: EnvironmentId.make("media-environment"),
  threadId: ThreadId.make("media-thread"),
};

it("reports a media failure in the refusal's own words", async () => {
  using env = setup();
  const lookup = deferred<PageLink>();
  const started = deferred<void>();
  const reported = deferred<Parameters<typeof toastManager.add>[0]>();
  mint.mockImplementation(() => {
    started.resolve();
    return lookup.promise;
  });
  using _toast = vi.spyOn(toastManager, "add").mockImplementation((toast) => {
    reported.resolve(toast);
    return "media-toast";
  });
  const content = (
    <ChatMarkdown
      cwd="/repo"
      threadRef={threadRef}
      text="[Open image](~/Downloads/image.png)"
    />
  );
  await using screen = await renderInRegistry(env.registry, content);
  const link = screen.container.querySelector<HTMLAnchorElement>(
    'a[href="~/Downloads/image.png"]',
  );
  expect(link).not.toBeNull();
  await act(async () => {
    link!.click();
    await started.promise;
  });
  await act(async () => {
    lookup.reject(new PageNotKeptError());
    await reported.promise;
  });
  expect(await reported.promise).toMatchObject({
    title: "Media unavailable",
    description: "Agents does not support this.",
  });
});

function markdown(workspaceMutationId?: string | null) {
  return (
    <ChatMarkdown
      cwd="/repo"
      imageBaseDir="/repo"
      threadRef={threadRef}
      text="![Diagram](diagram.svg)"
      workspaceMutationId={workspaceMutationId}
    />
  );
}

function renderedImage(container: HTMLElement) {
  return container
    .querySelector<HTMLImageElement>('img[alt="Diagram"]')
    ?.getAttribute("src");
}

it("ordinary chat keeps its embedded asset URL across renders and reopening", async () => {
  using env = setup();
  await using screen = await renderInRegistry(env.registry, markdown());
  expect(renderedImage(screen.container)).toBe(imageUrl("updated"));
  mint.mockResolvedValue(assetResult("changed"));

  await screen.update(markdown());
  await screen.update(null);
  await screen.update(markdown());

  expect(renderedImage(screen.container)).toBe(imageUrl("updated"));
  expect(mint).toHaveBeenCalledTimes(1);
});

it.each(["URL", "failure"] as const)(
  "reopening a file preview with no workspace mutation replaces its cached %s",
  async (cached) => {
    using env = setup();
    if (cached === "failure")
      mint.mockRejectedValueOnce(new Error("Image missing"));
    else mint.mockResolvedValueOnce(assetResult("stale"));
    await using screen = await renderInRegistry(env.registry, markdown(null));
    expect(renderedImage(screen.container)).toBe(
      cached === "URL" ? imageUrl("stale") : undefined,
    );
    await screen.update(null);

    mint.mockResolvedValue(assetResult("updated"));
    await screen.update(markdown(null));

    expect(renderedImage(screen.container)).toBe(imageUrl("updated"));
    expect(mint).toHaveBeenCalledTimes(2);
  },
);

it.each(["initial", "refresh"] as const)(
  "shows the latest workspace edit after a pending %s asset request settles",
  async (request) => {
    using env = setup();
    let resolvePending!: (value: PageLink) => void;
    const pending = new Promise<PageLink>((resolve) => {
      resolvePending = resolve;
    });
    await using screen = await renderInRegistry(env.registry, null);
    if (request === "refresh") {
      await screen.update(markdown("m0"));
      expect(renderedImage(screen.container)).toBe(imageUrl("updated"));
    }

    mint.mockReturnValueOnce(pending).mockResolvedValue(assetResult("latest"));
    await screen.update(markdown("m1"));
    const callsBeforeEdits = mint.mock.calls.length;
    await screen.update(markdown("m2"));
    await screen.update(markdown("m3"));
    expect(mint).toHaveBeenCalledTimes(callsBeforeEdits);

    await act(async () => {
      resolvePending(assetResult("before-edits"));
      await pending;
    });

    expect(renderedImage(screen.container)).toBe(imageUrl("latest"));
    expect(mint).toHaveBeenCalledTimes(callsBeforeEdits + 1);
    await screen.update(markdown("m3"));
    expect(mint).toHaveBeenCalledTimes(callsBeforeEdits + 1);
  },
);

it("lays a picture it has shown before out at its size while it loads", async () => {
  using env = setup();
  window.localStorage.removeItem("agents:image-sizes:v1");
  resetImageSizeMemoryForTest();
  mint.mockResolvedValue({
    url: `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"/>`,
    expiresAt: 1,
  });
  const content = (
    <ChatMarkdown
      cwd="/repo"
      threadRef={threadRef}
      text="![shot](/tmp/shot.png)"
    />
  );
  {
    await using screen = await renderInRegistry(env.registry, content);
    // Nothing says how big it is until it arrives: the slot is a guess.
    const slot = screen.container.querySelector<HTMLElement>(
      '[aria-label="Loading image"]',
    );
    expect(slot?.style.aspectRatio ?? "").toBe("");
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector<HTMLImageElement>("img[alt=shot]")?.style
          .aspectRatio,
      ).toBe("300 / 100"),
    );
  }

  // A reload: the page's memory is gone and the link has not been signed yet.
  resetImageSizeMemoryForTest();
  using reloaded = setup();
  mint.mockReturnValue(new Promise(() => {}));
  await using screen = await renderInRegistry(reloaded.registry, content);
  const slot = screen.container.querySelector<HTMLElement>(
    '[aria-label="Loading image"]',
  );
  expect(slot?.style.aspectRatio).toBe("300 / 100");
});
