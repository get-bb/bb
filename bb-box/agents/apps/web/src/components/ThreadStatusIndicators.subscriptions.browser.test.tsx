import type { PullRequestFact } from "@bb-box/agents-protocol";
import type { MouseEvent } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../index.css";

import { render } from "../../test/render";

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProject: () => null,
}));
import { ThreadPullRequestBadgeControl } from "./ThreadStatusIndicators";

it("keeps a long PR hover list in the viewport and lets the last row be selected", async () => {
  const previousViewport = {
    width: window.innerWidth,
    height: window.innerHeight,
  };
  await page.viewport(800, 480);
  await using _viewport = {
    [Symbol.asyncDispose]: () =>
      page.viewport(previousViewport.width, previousViewport.height),
  };
  const pullRequests = Array.from(
    { length: 40 },
    (_, index): PullRequestFact => ({
      host: "github.com",
      owner: "example",
      repo: "repo",
      number: index + 1,
      url: `https://github.com/example/repo/pull/${index + 1}`,
      title: "",
      state: "open",
      draft: false,
      updatedAt: Date.parse("2026-01-01T00:00:00Z"),
      trackedAt: Date.parse("2026-01-01T00:00:00Z"),
      trackedBy: "user",
    }),
  );
  const onOpenPullRequest = vi.fn((event: MouseEvent<HTMLElement>) =>
    event.preventDefault(),
  );
  await using screen = await render(
    <div style={{ position: "fixed", top: 220, left: 300 }}>
      <ThreadPullRequestBadgeControl
        badge={{ kind: "pull-request", others: 39, state: "open" }}
        pullRequests={pullRequests}
        number={1}
        url={pullRequests[0]!.url}
        status={null}
        onOpenList={() => {}}
        onOpenPullRequest={onOpenPullRequest}
      />
    </div>,
  );
  await userEvent.hover(screen.container.querySelector("button")!);
  const popup = () =>
    document.querySelector<HTMLElement>(".astryx-hover-card")!;
  await expect.poll(() => popup()?.querySelectorAll("a").length).toBe(40);
  await expect
    .poll(() => popup().getBoundingClientRect().top)
    .toBeGreaterThanOrEqual(0);
  await expect
    .poll(() => popup().getBoundingClientRect().bottom)
    .toBeLessThanOrEqual(window.innerHeight);

  const lastRow = popup().querySelector<HTMLAnchorElement>("li:last-child a")!;
  expect(lastRow.getBoundingClientRect().top).toBeGreaterThan(
    popup().getBoundingClientRect().bottom,
  );
  await userEvent.wheel(popup(), { delta: { y: 10_000 } });
  await expect
    .poll(() => lastRow.getBoundingClientRect().bottom)
    .toBeLessThanOrEqual(popup().getBoundingClientRect().bottom);
  expect(lastRow.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    popup().getBoundingClientRect().top,
  );
  await userEvent.click(lastRow);
  expect(onOpenPullRequest).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    lastRow.href,
  );
});
