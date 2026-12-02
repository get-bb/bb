// What the page keeps of its own, for the life of its frame: in memory.
//
// Do Code runs in bb next's sandboxed frame, whose origin is opaque (bb-next/docs/protocol/
// 4-frames.md): `localStorage`, `sessionStorage` and IndexedDB throw there, cookies are not
// sent, and there are no other tabs of the same origin to share anything with. Every part of the
// web app and of this client that kept something in the browser keeps it here instead, through
// `frameStorage`, which has `Storage`'s shape so that what used `localStorage` reads the same.
//
// This is the one place to change when something must outlive a reload: drafts, preferences and
// layout will be kept by the app's backend for each member, or by the browser once an app has an
// origin of its own (bb-next/docs/platform-needs.md, "Later"). Which keys are written here, and
// how badly each wants to survive a reload, is listed in the port's report.

/** A `Storage` that keeps its items in a map, for as long as the page lives. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(String(key)) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(String(key)),
    setItem: (key, value) => void items.set(String(key), String(value)),
  };
}

const kept = memoryStorage();
/** Where a test keeps the items instead (`keepFrameStorageInForTests`). */
const TEST_BACKING = Symbol.for("do-code:frame-storage-for-tests");
/**
 * Where the items are, each time one is asked for: the memory above, or a test's stand-in. The
 * stand-in is looked for on the global object, so that a test that loads the app's modules
 * afresh (`vi.resetModules`) still reaches it.
 */
const backing = (): Storage =>
  (globalThis as { [TEST_BACKING]?: () => Storage })[TEST_BACKING]?.() ?? kept;

/**
 * What the page keeps, where it kept it in `localStorage` (and `sessionStorage`) before: a
 * `Storage`, in memory for the life of the frame.
 */
export const frameStorage: Storage = {
  get length() {
    return backing().length;
  },
  clear: () => backing().clear(),
  getItem: (key) => backing().getItem(key),
  key: (index) => backing().key(index),
  removeItem: (key) => backing().removeItem(key),
  setItem: (key, value) => backing().setItem(key, value),
};

/**
 * For tests: keep items in the storage `resolve` answers, asked each time (a test that stands a
 * `localStorage` in for the window's drives the code that reads `frameStorage` with it).
 */
export function keepFrameStorageInForTests(resolve: () => Storage): void {
  (globalThis as { [TEST_BACKING]?: () => Storage })[TEST_BACKING] = resolve;
}
