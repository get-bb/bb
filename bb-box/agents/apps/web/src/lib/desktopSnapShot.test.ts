import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  dispatchSnapShotComposerFocus,
  subscribeSnapShotComposerFocus,
} from "./desktopSnapShot";

beforeEach(() => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: new EventTarget(),
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("window capture composer focus", () => {
  it("notifies active subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSnapShotComposerFocus(listener);

    dispatchSnapShotComposerFocus();
    expect(listener).toHaveBeenCalledOnce();

    unsubscribe();
    dispatchSnapShotComposerFocus();
    expect(listener).toHaveBeenCalledOnce();
  });
});
