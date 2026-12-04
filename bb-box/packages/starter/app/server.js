// The backend. The platform starts it with `node server.js` in this folder and routes the
// operations api.json declares to it, each already checked: who is calling, that they may, and
// that the input fits its schema. app-kit (vendor/app-kit.js) listens on PORT, answers the
// platform's health check, and verifies each call's token before a handler runs.
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AppError, apiOf, serve } from "./vendor/app-kit.js";

const api = apiOf(
  JSON.parse(readFileSync(new URL("./api.json", import.meta.url), "utf8")),
);

// What the app keeps lives in BB_DATA_DIR, a folder of its own that survives restarts and new
// versions. Never in this folder: a new version replaces it.
const file = join(process.env.BB_DATA_DIR, "notes.json");
let notes = [];
try {
  notes = JSON.parse(readFileSync(file, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const save = () => {
  // Written whole, then moved into place, so a stop halfway leaves the last good copy.
  writeFileSync(`${file}.new`, JSON.stringify(notes));
  renameSync(`${file}.new`, file);
};

// One handler per operation in api.json. `caller` is who called: id, name, email, role.
serve(api, {
  list: () => ({ notes }),
  add: ({ text }, caller) => {
    // An error api.json declares for this operation: the caller gets its name and this message.
    if (text.trim() === "")
      throw new AppError("Blank", "A note needs some words.");
    const note = {
      id: randomUUID(),
      text: text.trim(),
      by: caller.name,
      at: Date.now(),
    };
    notes.push(note);
    save();
    return { note };
  },
});
