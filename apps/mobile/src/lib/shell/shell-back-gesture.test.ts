import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  INITIAL_SHELL_BACK_GESTURE,
  backGestureHandshakeFields,
  receiveBackGesture,
  webViewBackGestureProps,
} from "./shell-back-gesture";

describe("shell back gesture", () => {
  it("advertises the WebKit back gesture on iOS only", () => {
    expect(backGestureHandshakeFields("ios")).toEqual({ backGesture: true });
    expect(backGestureHandshakeFields("android")).toEqual({});
  });

  it("leaves a page that never reports the gesture without any swipe", () => {
    expect(webViewBackGestureProps("ios", INITIAL_SHELL_BACK_GESTURE)).toEqual({
      allowsBackForwardNavigationGestures: false,
      backForwardNavigationGesturesEnabled: false,
    });
  });

  it("installs WebKit's swipe once the page reports, but keeps it off until armed", () => {
    expect(webViewBackGestureProps("ios", receiveBackGesture(false))).toEqual({
      allowsBackForwardNavigationGestures: true,
      backForwardNavigationGesturesEnabled: false,
    });
    expect(webViewBackGestureProps("ios", receiveBackGesture(true))).toEqual({
      allowsBackForwardNavigationGestures: true,
      backForwardNavigationGesturesEnabled: true,
    });
  });

  it("never installs the swipe on Android", () => {
    expect(
      webViewBackGestureProps("android", receiveBackGesture(true)),
    ).toEqual({
      allowsBackForwardNavigationGestures: false,
      backForwardNavigationGesturesEnabled: false,
    });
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
