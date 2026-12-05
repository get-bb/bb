import { describe, expect, it } from "vitest";
import {
  createHapticsPreferenceStore,
  HAPTICS_ENABLED_STORAGE_KEY,
} from "./haptics-policy";

describe("createHapticsPreferenceStore", () => {
  it("reads the stored value, persists changes and notifies once per change", () => {
    const backing = new Map<string, string>([
      [HAPTICS_ENABLED_STORAGE_KEY, "false"],
    ]);
    const store = createHapticsPreferenceStore({
      getString: (key) => backing.get(key),
      set: (key, value) => backing.set(key, value),
    });
    expect(store.isEnabled()).toBe(false);
    let notified = 0;
    const unsubscribe = store.subscribe(() => {
      notified += 1;
    });
    store.setEnabled(false);
    expect(notified).toBe(0);
    store.setEnabled(true);
    expect(notified).toBe(1);
    expect(backing.get(HAPTICS_ENABLED_STORAGE_KEY)).toBe("true");
    unsubscribe();
    store.setEnabled(false);
    expect(notified).toBe(1);
    expect(store.isEnabled()).toBe(false);
  });
});
