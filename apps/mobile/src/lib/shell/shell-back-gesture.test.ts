import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  allowsWebViewBackGesture,
  backGestureHandshakeFields,
} from "./shell-back-gesture";

describe("shell back gesture", () => {
  it("advertises the WebKit back gesture on iOS only", () => {
    expect(backGestureHandshakeFields("ios")).toEqual({ backGesture: true });
    expect(backGestureHandshakeFields("android")).toEqual({});
  });

  it("enables WebKit's swipe only after the page arms it on iOS", () => {
    expect(allowsWebViewBackGesture("ios", false)).toBe(false);
    expect(allowsWebViewBackGesture("ios", true)).toBe(true);
    expect(allowsWebViewBackGesture("android", true)).toBe(false);
  });

  it("keeps Android predictive back off", () => {
    const appJson: unknown = JSON.parse(
      readFileSync(new URL("../../../app.json", import.meta.url), "utf8"),
    );
    expect(appJson).toMatchObject({
      expo: { android: { predictiveBackGestureEnabled: false } },
    });
  });
});
