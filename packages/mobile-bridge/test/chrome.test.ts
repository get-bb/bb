import { describe, expect, it } from "vitest";
import {
  parseNativeShellHandshake,
  parsePageToShellMessage,
  parseShellToPageCoreEvent,
  parseShellToPageEvent,
  type ChromeSnapshot,
} from "../src/index.js";

const snapshot: ChromeSnapshot = {
  revision: 3,
  colorScheme: "dark",
  items: [
    {
      id: "sidebar-toggle",
      label: "Toggle sidebar",
      symbol: "sidebar.left",
      frame: { x: 12, y: 59, width: 36, height: 36 },
      hidden: false,
    },
    {
      id: "thread-menu",
      label: "Thread actions",
      symbol: "ellipsis",
      frame: { x: 300, y: 59, width: 36, height: 36 },
      hidden: false,
      menu: [
        {
          entries: [
            { id: "thread-menu/s0e0", label: "Pin", symbol: "pin" },
            {
              id: "thread-menu/s0e1",
              label: "Model",
              children: [
                { id: "thread-menu/s0e1c0", label: "Fast", selected: true },
              ],
            },
          ],
        },
        {
          entries: [
            {
              id: "thread-menu/s1e0",
              label: "Delete",
              symbol: "trash",
              destructive: true,
            },
          ],
        },
      ],
    },
  ],
};

function parse(value: unknown) {
  return parsePageToShellMessage(JSON.stringify(value));
}

describe("glass chrome messages", () => {
  it("accepts a chrome snapshot with buttons, a sectioned menu and a submenu", () => {
    const parsed = parse({ type: "chrome", snapshot });
    expect(parsed).toEqual({
      ok: true,
      message: { type: "chrome", snapshot },
    });
  });

  it("rejects a symbol that is not an SF Symbol name so the shell never draws a broken image", () => {
    const [first] = snapshot.items;
    const parsed = parse({
      type: "chrome",
      snapshot: {
        ...snapshot,
        items: [{ ...first, symbol: "<svg>" }],
      },
    });
    expect(parsed.ok).toBe(false);
  });

  it("rejects ids outside the wire alphabet; pages percent-encode identities, never raw text", () => {
    const [first] = snapshot.items;
    const parsed = parse({
      type: "chrome",
      snapshot: { ...snapshot, items: [{ ...first, id: "Opus 4.5" }] },
    });
    expect(parsed.ok).toBe(false);
  });

  it("rejects a submenu nested inside a submenu", () => {
    const parsed = parse({
      type: "chrome",
      snapshot: {
        ...snapshot,
        items: [
          {
            ...snapshot.items[0],
            menu: [
              {
                entries: [
                  {
                    id: "a",
                    label: "A",
                    children: [
                      {
                        id: "b",
                        label: "B",
                        children: [{ id: "c", label: "C" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(parsed.ok).toBe(false);
  });

  it("accepts an action sheet and requires at least one entry", () => {
    const sheet = {
      id: "sheet-0",
      title: "Archive thread?",
      entries: [{ id: "archive", label: "Archive", destructive: true }],
    };
    expect(parse({ type: "action-sheet", sheet }).ok).toBe(true);
    expect(
      parse({ type: "action-sheet", sheet: { ...sheet, entries: [] } }).ok,
    ).toBe(false);
  });
});

describe("glass chrome events", () => {
  it("parses a tap, a menu pick and an action sheet result", () => {
    expect(
      parseShellToPageEvent({
        type: "chrome-activate",
        revision: 3,
        itemId: "sidebar-toggle",
      }),
    ).not.toBeNull();
    expect(
      parseShellToPageEvent({
        type: "chrome-activate",
        revision: 3,
        itemId: "thread-menu",
        entryId: "thread-menu/s0e0",
      }),
    ).not.toBeNull();
    expect(
      parseShellToPageEvent({
        type: "action-sheet-result",
        id: "sheet-0",
        entryId: null,
      }),
    ).not.toBeNull();
  });
});

describe("core shell event parser", () => {
  const chromeEvents = [
    { type: "chrome-activate", revision: 3, itemId: "sidebar-toggle" },
    { type: "action-sheet-result", id: "sheet-0", entryId: "delete" },
  ];
  const coreEvents = [
    { type: "resume" },
    { type: "voice-level", level: 0.5 },
    { type: "navigate", path: "/threads/thr_1" },
    {
      type: "response",
      id: "r1",
      response: { ok: true, result: { recording: true } },
    },
  ];

  it("leaves glass chrome events to the full parser", () => {
    for (const event of chromeEvents) {
      expect(parseShellToPageCoreEvent(event)).toBeNull();
      expect(parseShellToPageEvent(event)).toEqual(event);
    }
  });

  it("reads the same core events as the full parser", () => {
    for (const event of coreEvents) {
      expect(parseShellToPageCoreEvent(event)).toEqual(event);
      expect(parseShellToPageEvent(event)).toEqual(event);
    }
  });

  it("drops unknown and malformed events without throwing", () => {
    for (const event of [
      null,
      "resume",
      { type: "future-event" },
      { type: "chrome-activate", revision: -1, itemId: "x" },
    ]) {
      expect(parseShellToPageCoreEvent(event)).toBeNull();
      expect(parseShellToPageEvent(event)).toBeNull();
    }
  });
});

describe("glass chrome capability", () => {
  it("is a capability older pages drop and newer pages read", () => {
    const parsed = parseNativeShellHandshake({
      bridgeVersion: 7,
      appVersion: "0.52.0",
      platform: "ios",
      profileMode: "direct",
      secureContext: false,
      safeArea: { top: 62, right: 0, bottom: 34, left: 0 },
      capabilities: ["haptic", "glass-chrome"],
    });
    expect(parsed?.capabilities).toEqual(["haptic", "glass-chrome"]);
  });
});

describe("glass chrome limits", () => {
  function menuWith(rows: number) {
    return [
      {
        entries: [
          {
            id: "move",
            label: "Move to section",
            children: Array.from(
              { length: Math.min(rows - 1, 64) },
              (_, i) => ({
                id: `move/${String(i)}`,
                label: `Section ${String(i)}`,
              }),
            ),
          },
          ...Array.from({ length: Math.max(0, rows - 65) }, (_, i) => ({
            id: `row-${String(i)}`,
            label: `Row ${String(i)}`,
          })),
        ],
      },
    ];
  }

  function itemWith(id: string, rows: number) {
    return {
      id,
      label: "Thread actions",
      symbol: "ellipsis",
      frame: { x: 0, y: 0, width: 40, height: 40 },
      hidden: false,
      menu: menuWith(rows),
    };
  }

  it("bounds each menu and the whole snapshot, not just each list", () => {
    const fits = {
      revision: 1,
      colorScheme: "light",
      items: [itemWith("a", 128)],
    };
    expect(parse({ type: "chrome", snapshot: fits }).ok).toBe(true);
    const tooLong = { ...fits, items: [itemWith("a", 129)] };
    expect(parse({ type: "chrome", snapshot: tooLong }).ok).toBe(false);
    const tooMany = {
      ...fits,
      items: [itemWith("a", 128), itemWith("b", 128), itemWith("c", 2)],
    };
    expect(parse({ type: "chrome", snapshot: tooMany }).ok).toBe(false);
  });

  it("accepts percent-encoded identity ids", () => {
    const item = {
      ...itemWith("thread-menu", 2),
      menu: [
        {
          entries: [
            {
              id: "bb--core%2Fmove",
              label: "Move",
              children: [{ id: "bb--core%2Fmove/sec%20one", label: "One" }],
            },
          ],
        },
      ],
    };
    expect(
      parse({
        type: "chrome",
        snapshot: { revision: 1, colorScheme: "light", items: [item] },
      }).ok,
    ).toBe(true);
  });
});
