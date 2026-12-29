// @vitest-environment jsdom

import { beforeEach, expect, it } from "vitest";
import {
  forgetLoadedPluginCrashesForTest,
  formatPluginCrash,
  getPluginCrashes,
  PLUGIN_CRASH_LOG_STORAGE_KEY,
  recordPluginCrash,
  removeSensitiveText,
  type PluginCrash,
} from "./plugin-crash-log";

const crash = (overrides: Partial<PluginCrash>): PluginCrash => ({
  at: Date.now(),
  pluginId: "board",
  slotKind: "navPanel",
  slotId: "main",
  name: "Error",
  message: "kaboom",
  stack: "Error: kaboom\n    at Board (app.js:1:1)",
  componentStack: "\n    at Board",
  ...overrides,
});

beforeEach(() => {
  window.localStorage.clear();
  forgetLoadedPluginCrashesForTest();
});

it("keeps the newest twenty crashes, one per slot and message", () => {
  recordPluginCrash(crash({ message: "crash 24", at: Date.now() - 1000 }));
  for (let index = 0; index < 25; index += 1) {
    recordPluginCrash(crash({ message: `crash ${index}` }));
  }
  forgetLoadedPluginCrashesForTest();

  expect(getPluginCrashes().map(({ message }) => message)).toEqual(
    Array.from({ length: 20 }, (_, index) => `crash ${24 - index}`),
  );
});

it("drops crashes older than a week and survives a broken record", () => {
  recordPluginCrash(crash({ at: Date.now() - 8 * 24 * 60 * 60 * 1000 }));
  forgetLoadedPluginCrashesForTest();
  expect(getPluginCrashes()).toEqual([]);

  window.localStorage.setItem(PLUGIN_CRASH_LOG_STORAGE_KEY, "{not json");
  forgetLoadedPluginCrashesForTest();
  expect(getPluginCrashes()).toEqual([]);
});

it("keeps crashes that another tab recorded", () => {
  expect(getPluginCrashes()).toEqual([]);
  window.localStorage.setItem(
    PLUGIN_CRASH_LOG_STORAGE_KEY,
    JSON.stringify([crash({ message: "other tab" })]),
  );
  recordPluginCrash(crash({ message: "this tab" }));

  expect(getPluginCrashes().map(({ message }) => message)).toEqual([
    "this tab",
    "other tab",
  ]);
});

it.each([
  ["Bad header Authorization: Bearer abc.def-123", "abc.def-123"],
  ['Unexpected {"apiKey":"k-1234","title":"x"}', "k-1234"],
  ["login failed: password=hunter2, retry", "hunter2"],
  ["clone https://ada:pw123@github.com/a/b failed", "pw123"],
  ["GET https://api.test/items?session=s3cr3t#top 500", "s3cr3t"],
  ["bad key sk-ant-REDACTED", "abcdefgh12345"],
  ["bad token ghp_abcdefghij0123456789", "abcdefghij"],
  ["no user ada@example.com", "ada@example.com"],
  ["ENOENT /home/ada/project/a.ts", "/ada/"],
  ["ENOENT C:\\Users\\ada\\a.ts", "\\ada\\"],
])("removes the sensitive part of %s", (text, secret) => {
  expect(removeSensitiveText(text)).not.toContain(secret);
});

it("leaves the bundle address, position and message readable", () => {
  const text =
    "TypeError: Cannot read properties of undefined (reading 'token')\n    at Board (http://localhost:4000/api/v1/plugins/board/assets/app.js?h=1a2b3c:12:34)";
  expect(removeSensitiveText(text)).toBe(text);
});

it("formats a crash for a bug report", () => {
  expect(formatPluginCrash(crash({ at: 0 }))).toBe(
    [
      "Plugin: board",
      "Slot: navPanel/main",
      "Time: 1970-01-01T00:00:00.000Z",
      "Error: kaboom",
      "",
      "Stack:",
      "Error: kaboom",
      "    at Board (app.js:1:1)",
      "",
      "Components:",
      "at Board",
    ].join("\n"),
  );
});
