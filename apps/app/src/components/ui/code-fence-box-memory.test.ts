import { createMemoryStorage } from "@bb/test-helpers";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  recallCodeFenceBox,
  rememberCodeFenceBox,
  resetCodeFenceBoxMemoryForTest,
} from "./code-fence-box-memory";

const localStorage = createMemoryStorage();
const idleCallbacks: Array<() => void> = [];
vi.stubGlobal("window", {
  localStorage,
  requestIdleCallback: (callback: () => void) => idleCallbacks.push(callback),
  cancelIdleCallback: () => {},
});

const BOX = { width: 600, height: 320, marginTop: 12, marginBottom: 12 };
const STORED_MESSAGES = 500;

function messageKey(messageId: string): string {
  return `bb.code-fence-boxes.1.${messageId}`;
}

function runIdleCallbacks(): void {
  for (const callback of idleCallbacks.splice(0)) callback();
}

beforeEach(() => {
  resetCodeFenceBoxMemoryForTest();
  idleCallbacks.length = 0;
});

afterEach(() => {
  localStorage.clear();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("code fence box memory", () => {
  it("drops the boxes of the messages seen longest ago, counting a reopened message as just seen", () => {
    for (let index = 1; index <= STORED_MESSAGES; index += 1) {
      localStorage.setItem(
        messageKey(`m${index}`),
        JSON.stringify({ seen: index, fences: { "0": [BOX] } }),
      );
    }

    rememberCodeFenceBox("m1", 0, BOX);
    rememberCodeFenceBox("fresh", 0, BOX);
    runIdleCallbacks();

    expect(localStorage.getItem(messageKey("m2"))).toBeNull();
    for (const kept of ["m1", "m3", `m${STORED_MESSAGES}`, "fresh"]) {
      expect(localStorage.getItem(messageKey(kept))).not.toBeNull();
    }
    expect(recallCodeFenceBox("m1", 0, 600)).toEqual(BOX);
  });
});
