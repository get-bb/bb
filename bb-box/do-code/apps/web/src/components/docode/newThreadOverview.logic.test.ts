import { describe, expect, it } from "vite-plus/test";

import {
  dayGroup,
  groupByDay,
  inTab,
  monthOfMessages,
  type MyPullRequest,
  shortAge,
  startOfMonth,
} from "./newThreadOverview.logic";

const at = (text: string) => new Date(text).getTime();
const pull = (
  number: number,
  updatedAt: number,
  state: MyPullRequest["state"] = "open",
): MyPullRequest => ({
  owner: "acme",
  repo: "site",
  number,
  title: `Change ${number}`,
  state,
  url: `https://github.com/acme/site/pull/${number}`,
  updatedAt,
  mergedAt: state === "merged" ? updatedAt : null,
});

describe("the new thread page's pull requests", () => {
  const now = at("2026-11-07T15:00:00");

  it("go under today, yesterday, this week or earlier, by local day", () => {
    expect(dayGroup(at("2026-11-07T00:10:00"), now)).toBe("Today");
    expect(dayGroup(at("2026-11-06T23:50:00"), now)).toBe("Yesterday");
    expect(dayGroup(at("2026-11-02T12:00:00"), now)).toBe("This week");
    expect(dayGroup(at("2026-10-20T12:00:00"), now)).toBe("Earlier");
    const groups = groupByDay(
      [
        pull(3, at("2026-11-07T10:00:00")),
        pull(2, at("2026-11-07T09:00:00")),
        pull(1, at("2026-11-06T09:00:00")),
      ],
      now,
    );
    expect(
      groups.map((group) => [
        group.label,
        group.pulls.map((one) => one.number),
      ]),
    ).toEqual([
      ["Today", [3, 2]],
      ["Yesterday", [1]],
    ]);
  });

  it("count drafts as open, and say their age shortly", () => {
    expect(inTab("open", pull(1, now, "draft"))).toBe(true);
    expect(inTab("open", pull(1, now, "merged"))).toBe(false);
    expect(inTab("merged", pull(1, now, "merged"))).toBe(true);
    expect(inTab("all", pull(1, now, "closed"))).toBe(true);
    expect(shortAge(now - 30_000, now)).toBe("now");
    expect(shortAge(now - 4 * 60_000, now)).toBe("4m");
    expect(shortAge(now - 3 * 3_600_000, now)).toBe("3h");
    expect(shortAge(now - 2 * 86_400_000, now)).toBe("2d");
  });
});

describe("this month's messages", () => {
  const now = at("2026-11-10T12:00:00");
  const hour = (text: string) => Math.floor(at(text) / 3_600_000) * 3_600_000;

  it("are counted from the first of the month, and set beside as far into last month", () => {
    const activity = {
      since: startOfMonth(now, 1),
      hours: [
        [hour("2026-10-02T09:00:00"), 4],
        [hour("2026-10-20T09:00:00"), 50],
        [hour("2026-11-01T09:00:00"), 3],
        [hour("2026-11-09T09:00:00"), 3],
      ] as [number, number][],
    };
    expect(monthOfMessages(activity, now)).toEqual({ count: 6, change: 50 });
  });

  it("are set beside nothing where last month had none", () => {
    const activity = {
      since: startOfMonth(now, 1),
      hours: [[hour("2026-11-09T09:00:00"), 7]] as [number, number][],
    };
    expect(monthOfMessages(activity, now)).toEqual({ count: 7, change: null });
  });
});
