import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  backGestureHandshakeFields,
  disarmBackGestureOnLoadStart,
  webViewBackGestureProps,
} from "./shell-back-gesture";

const scope = "profile#https://bb.example#";

describe("shell back gesture", () => {
  it("advertises the WebKit back gesture on iOS only", () => {
    expect(backGestureHandshakeFields("ios")).toEqual({ backGesture: true });
    expect(backGestureHandshakeFields("android")).toEqual({});
  });

  it("leaves a page that never reports the gesture without any swipe", () => {
    expect(webViewBackGestureProps("ios", null, scope)).toEqual({
      allowsBackForwardNavigationGestures: false,
      backForwardNavigationGesturesEnabled: false,
    });
  });

  it("installs WebKit's swipe once the page reports, but keeps it off until armed", () => {
    expect(
      webViewBackGestureProps("ios", { scope, enabled: false }, scope),
    ).toEqual({
      allowsBackForwardNavigationGestures: true,
      backForwardNavigationGesturesEnabled: false,
    });
    expect(
      webViewBackGestureProps("ios", { scope, enabled: true }, scope),
    ).toEqual({
      allowsBackForwardNavigationGestures: true,
      backForwardNavigationGesturesEnabled: true,
    });
  });

  it("drops a report from another profile or an earlier load", () => {
    expect(
      webViewBackGestureProps(
        "ios",
        { scope, enabled: true },
        "other-profile#https://bb.example#",
      ),
    ).toEqual({
      allowsBackForwardNavigationGestures: false,
      backForwardNavigationGesturesEnabled: false,
    });
  });

  it("disarms when the page starts a new main-frame load until it reports again", () => {
    const reloading = disarmBackGestureOnLoadStart({ scope, enabled: true });
    expect(webViewBackGestureProps("ios", reloading, scope)).toEqual({
      allowsBackForwardNavigationGestures: true,
      backForwardNavigationGesturesEnabled: false,
    });
    expect(disarmBackGestureOnLoadStart(null)).toBeNull();
  });

  it("never installs the swipe on Android", () => {
    expect(
      webViewBackGestureProps("android", { scope, enabled: true }, scope),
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
