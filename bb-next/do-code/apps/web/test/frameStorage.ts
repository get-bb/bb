// The tests' setup: what the app keeps (@do-code/client/frameStorage) is kept in whatever
// `localStorage` the test stands in for the window's, or Chromium's own in a browser test, so
// that a test can seed it and read it back as it did before the app moved off the browser's
// storage. Without one (a unit test that stubs nothing), in memory.
import { keepFrameStorageInForTests } from "@do-code/client/frameStorage";

const memory = new Map<string, string>();
const fallback: Storage = {
  get length() {
    return memory.size;
  },
  clear: () => memory.clear(),
  getItem: (key) => memory.get(key) ?? null,
  key: (index) => [...memory.keys()][index] ?? null,
  removeItem: (key) => void memory.delete(key),
  setItem: (key, value) => void memory.set(key, String(value)),
};

// A test whose stand-in throws (storage refused) sees the refusal, as the code it drives would.
keepFrameStorageInForTests(() => {
  const scope = globalThis as { window?: { localStorage?: Storage }; localStorage?: Storage };
  return scope.window?.localStorage ?? scope.localStorage ?? fallback;
});
