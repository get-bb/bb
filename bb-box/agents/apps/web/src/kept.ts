// agents: what the page keeps (`frameStorage`), kept by Agents' backend for the person
// (`users.kept`, `users.keep`), so that a draft, the General and Appearance settings and the
// layout outlive a reload and reach the person's other tabs. main.tsx waits for the first read
// before anything of the app is made, so that every store reads what was kept.
import {
  flushFrameStorage,
  keepFrameStorage,
} from "@bb-box/agents-client/frameStorage";
import { GivenUp, Unreached } from "@bb-box/agents-client/page";

import { COMPOSER_DRAFT_KEY_PREFIX } from "./composerDraftKeeping";
import { thisPage } from "./page";

/** How long a draft's change waits for the next keystroke before it is written. */
const DRAFT_WRITE_DELAY_MS = 600;
/** Every other change: those made together go as one write per key. */
const WRITE_DELAY_MS = 50;

type KeptLive = { key: string; revision: number };

/** How long a change of `key` waits for the next before it is written. */
export const keptWriteDelay = (key: string) =>
  key.startsWith(COMPOSER_DRAFT_KEY_PREFIX)
    ? DRAFT_WRITE_DELAY_MS
    : WRITE_DELAY_MS;

/** Keep what the page keeps with the backend, where it serves it. */
export async function keepWhatThePageKeeps(): Promise<void> {
  const page = thisPage();
  if (!page.serves("users.kept") || !page.serves("users.keep")) return;
  await keepFrameStorage(
    {
      kept: async (keys) =>
        (
          (await page.call(
            "users.kept",
            keys === undefined ? {} : { keys: [...keys] },
          )) as {
            items: { key: string; value: string; revision: number }[];
          }
        ).items,
      keep: async (key, value, options) =>
        (
          (await page.call("users.keep", { key, value }, options)) as {
            revision: number;
          }
        ).revision,
      follow: (handlers) =>
        page.followMember({
          event(event) {
            if (event.type !== "live" || event.name !== "users.kept") return;
            const { key, revision } = event.value as KeptLive;
            handlers.changed(key, revision);
          },
          closed: handlers.closed,
        }),
    },
    {
      delayOf: keptWriteDelay,
      unreached: (error) =>
        error instanceof Unreached || error instanceof GivenUp,
      // The backend's own words (a value too large, too many kept), once for the key.
      refused: (_key, error) =>
        void import("./toasts").then(({ toastManager }) =>
          toastManager.add({
            type: "error",
            title:
              error instanceof Error
                ? error.message
                : "This could not be kept.",
          }),
        ),
      // What another tab of the person's kept reaches this one as the browser's own `storage`
      // event would have, which the stores and hooks that keep things already listen for.
      changed: (key, oldValue, newValue) =>
        window.dispatchEvent(
          new StorageEvent("storage", { key, oldValue, newValue }),
        ),
    },
  );
  // The page going: what waits is written now, and still leaves after it has gone (a reload
  // keeps the words typed in its last half second).
  window.addEventListener("pagehide", () =>
    flushFrameStorage({ keepalive: true }),
  );
}
