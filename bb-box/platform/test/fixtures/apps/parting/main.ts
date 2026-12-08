/**
 * The parting fixture's backend: keeps each note it is sent (the first 20 characters of it,
 * and its length), and holds `hold` calls until `release`.
 */
import { serve } from "@bb-box/app-kit";
import { partingApi } from "./api.ts";

const notes: string[] = [];
let held: Array<() => void> = [];

serve(partingApi, {
  note: ({ text }) => {
    notes.push(`${text.slice(0, 20)} (${text.length})`);
    return {};
  },
  notes: () => ({ notes }),
  hold: () => new Promise<object>((resolve) => held.push(() => resolve({}))),
  release: () => {
    for (const release of held) release();
    held = [];
    return {};
  },
});
