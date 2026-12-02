import { describe, expect, it } from "vite-plus/test";

import { keyBytes, pushSupport, threadFromHash } from "./doCodePush";

const browser = {
  serviceWorker: true,
  pushManager: true,
  notification: true,
  secure: true,
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0.0.0 Safari/537.36",
  touchPoints: 0,
  standalone: false,
};
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Version/18.5 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.5 Safari/605.1.15";

describe("whether this browser can have push notifications", () => {
  it("can where it has a service worker, a push manager and notifications, over https", () => {
    expect(pushSupport(browser)).toBe("ok");
    expect(pushSupport({ ...browser, standalone: true })).toBe("ok");
  });

  it("cannot where any of those is missing", () => {
    expect(pushSupport({ ...browser, pushManager: false })).toBe("unsupported");
    expect(pushSupport({ ...browser, serviceWorker: false })).toBe("unsupported");
    expect(pushSupport({ ...browser, notification: false })).toBe("unsupported");
    expect(pushSupport({ ...browser, secure: false })).toBe("unsupported");
  });

  it("says to install first on an iPhone or iPad, where only the app on the Home Screen has them", () => {
    const safari = { ...browser, pushManager: false, notification: false };
    expect(pushSupport({ ...safari, userAgent: IPHONE, touchPoints: 5 })).toBe("needs-install");
    // An iPad says it is a Mac, and has a touch screen.
    expect(pushSupport({ ...safari, userAgent: IPAD, touchPoints: 5 })).toBe("needs-install");
    // A Mac's Safari without them is simply without them.
    expect(pushSupport({ ...safari, userAgent: IPAD, touchPoints: 0 })).toBe("unsupported");
    // Installed, and still without them (an old system): there is nothing more to do.
    expect(pushSupport({ ...safari, userAgent: IPHONE, touchPoints: 5, standalone: true })).toBe(
      "unsupported",
    );
    // Installed, with them.
    expect(pushSupport({ ...browser, userAgent: IPHONE, touchPoints: 5, standalone: true })).toBe(
      "ok",
    );
  });
});

describe("the deployment's key and a tapped notification's thread", () => {
  it("reads the key's bytes from its base64url text", () => {
    expect([...keyBytes("BAEC_-8")]).toEqual([4, 1, 2, 255, 239]);
  });

  it("takes a thread's id from the address a tap opened, and nothing that is not one", () => {
    expect(threadFromHash("#do-code-thread=08bfb0c5-cb7d-45a8-aff0-8341c65a9c09")).toBe(
      "08bfb0c5-cb7d-45a8-aff0-8341c65a9c09",
    );
    expect(threadFromHash("")).toBeNull();
    expect(threadFromHash("#settings")).toBeNull();
    expect(threadFromHash("#do-code-thread=")).toBeNull();
    expect(threadFromHash("#do-code-thread=../../login")).toBeNull();
    expect(threadFromHash("#do-code-thread=a b")).toBeNull();
  });
});
