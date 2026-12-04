// The page. It runs in a sandboxed frame inside the shell: app-kit's `connect` gets who is signed
// in and a token from the shell, and the page calls the backend's operations through the
// platform. Its look and its small helpers are the kit's (vendor/bb-box.css, vendor/bb-box.js):
// the page has no styles of its own.
import { connect } from "./vendor/app-kit-frontend.js";
import { ask, busy, el, isSend, when } from "./vendor/bb-box.js";

const bb = await connect();
// The API by its name in api.json.
const notes = bb.api("app.local.notes");
// Light or dark as the shell is.
bb.onTheme((theme) => (document.documentElement.dataset.theme = theme));

const form = document.getElementById("new-note");
const list = document.getElementById("notes");
const notice = document.getElementById("notice");

// ---- Who may do what ----

// The backend decides (api.json's NotYours); the page leaves out what would be refused.
const mine = (note) => note.author.id === bb.me.id;
const mayDelete = (note) => mine(note) || bb.me.role === "owner";

// ---- A note ----

/** Each note's row by the note's id: the note as last heard, whether it is being edited, its <li>. */
const rows = new Map();

/** Draws a note in its row: its words, who wrote it and when, and what this person may do. */
const show = (row) => {
  const { note } = row;
  const who = mine(note) ? "You" : note.author.name;
  const edited = note.editedAt === undefined ? "" : ", edited";
  row.element.replaceChildren(
    el(
      "div",
      { class: "bb-row-text" },
      el("p", { class: "bb-text" }, note.text),
      el("p", { class: "bb-small" }, `${who}, `, when(note.createdAt), edited),
    ),
    el(
      "div",
      { class: "bb-row-end" },
      mine(note) &&
        el("button", { class: "bb-quiet", onclick: () => edit(row) }, "Edit"),
      mayDelete(note) &&
        el(
          "button",
          { class: "bb-quiet", onclick: () => remove(row) },
          "Delete",
        ),
    ),
  );
};

/** Edits a note in its row: Save or Ctrl+Enter keeps the change, Cancel or Escape drops it. */
const edit = (row) => {
  row.editing = true;
  const field = el("textarea", { "aria-label": "Note", maxlength: 10000 });
  field.value = row.note.text;
  const refusal = el("p", { class: "bb-refusal", role: "alert" });
  const close = () => {
    row.editing = false;
    // Deleted by someone else meanwhile: the row goes now.
    if (rows.get(row.note.id) !== row) {
      row.element.remove();
      showIfEmpty();
      return form.elements.text.focus();
    }
    show(row);
    row.element.querySelector("button").focus();
  };
  const save = async (event) => {
    event.preventDefault();
    refusal.textContent = "";
    try {
      const id = row.note.id;
      const answer = await busy(editor, () =>
        notes.call("edit", { id, text: field.value }),
      );
      row.note = answer.note;
      close();
    } catch (error) {
      // Said in the row; the person's words stay in the field.
      refusal.textContent = error.message;
      field.focus();
    }
  };
  const keys = (event) => {
    if (isSend(event)) editor.requestSubmit();
    if (event.key === "Escape") close();
  };
  const editor = el(
    "form",
    { class: "bb-stack", onsubmit: save, onkeydown: keys },
    field,
    el(
      "div",
      { class: "bb-actions" },
      refusal,
      el(
        "button",
        { class: "bb-quiet", type: "button", onclick: close },
        "Cancel",
      ),
      el("button", { class: "bb-primary" }, "Save"),
    ),
  );
  row.element.replaceChildren(editor);
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
};

/** Deletes a note once the person has said yes, and moves on to the next one. */
const remove = async (row) => {
  const line = row.note.text.split("\n")[0];
  const quoted =
    line.length > 60 ? `${line.slice(0, 60).trimEnd()}\u2026` : line;
  const deleted = await ask({
    title: "Delete this note?",
    text: `\u201c${quoted}\u201d is deleted for everyone. This cannot be undone.`,
    action: "Delete",
    run: () => notes.call("delete", { id: row.note.id }),
  });
  if (!deleted) return;
  const next =
    row.element.nextElementSibling ?? row.element.previousElementSibling;
  drop(row.note.id);
  (next?.querySelector("button") ?? form.elements.text).focus();
};

// ---- The list, newest first ----

/** Puts a note in the list, or shows it anew if it is there already. */
const put = (note) => {
  const known = rows.get(note.id);
  if (known !== undefined) {
    known.note = note;
    if (!known.editing) show(known);
    return;
  }
  const element = el("li", { class: "bb-row", "data-note": note.id });
  const row = { note, editing: false, element };
  rows.set(note.id, row);
  show(row);
  const older = [...list.children].find(
    (element) =>
      rows.get(element.dataset.note)?.note.createdAt < note.createdAt,
  );
  list.insertBefore(row.element, older ?? null);
  showIfEmpty();
};

/** Takes a note out of the list. One being edited stays until it is closed: Save says it is gone. */
const drop = (id) => {
  const row = rows.get(id);
  if (row === undefined) return;
  rows.delete(id);
  if (!row.editing) row.element.remove();
  showIfEmpty();
};

/** Shows every note as read from the backend, keeping any being edited as they are. */
const showAll = (all) => {
  const open = [...rows.values()].filter((row) => row.editing);
  rows.clear();
  for (const row of open) rows.set(row.note.id, row);
  list.replaceChildren(...open.map((row) => row.element));
  for (const note of all) put(note);
  showIfEmpty();
};

/** "No notes yet." while there are none. */
const showIfEmpty = () => {
  if (list.querySelector(".bb-row") === null)
    list.replaceChildren(el("li", { class: "bb-empty" }, "No notes yet."));
  else list.querySelector(".bb-empty")?.remove();
};

/** In place of the list: why it could not be read, and a way to try again. */
const failed = (error) => {
  rows.clear();
  list.replaceChildren(
    el(
      "li",
      { class: "bb-row" },
      el("p", { class: "bb-row-text bb-refusal" }, error.message),
      el(
        "div",
        { class: "bb-row-end" },
        el("button", { onclick: start }, "Try again"),
      ),
    ),
  );
};

// ---- Writing a note ----

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const refusal = form.querySelector(".bb-refusal");
  refusal.textContent = "";
  try {
    const text = form.elements.text.value;
    const answer = await busy(form, () => notes.call("add", { text }));
    form.reset();
    put(answer.note);
  } catch (error) {
    refusal.textContent = error.message;
  }
  form.elements.text.focus();
});
form.elements.text.addEventListener("keydown", (event) => {
  if (isSend(event)) form.requestSubmit();
});

// ---- Others' changes, as they happen ----

/** One event of the topic `changes` (api.json), done to the list. */
const apply = (event) => {
  if (event.type === "added" || event.type === "edited") put(event.note);
  if (event.type === "deleted") drop(event.id);
};

// Subscribe first, then read the list, so that nothing done in between is missed: events that
// arrive while the list is being read are held, then applied on top of it, in order.
let held = [];
const read = async () => {
  held = [];
  const answer = await notes.call("list", {});
  showAll(answer.notes);
  const late = held;
  held = undefined;
  late.forEach(apply);
};
const hear = (event) => (held === undefined ? apply(event) : held.push(event));
let listening = false;
async function start() {
  try {
    if (!listening) {
      // Events were missed (the platform started again, say): read the whole list again.
      await notes.subscribe("changes", undefined, hear, {
        onGone: () => read().catch(failed),
      });
      listening = true;
    }
    await read();
  } catch (error) {
    failed(error);
  }
}

// ---- The connection ----

// While changes cannot arrive, the page says so; what it missed is read once they can.
let link = "live";
let backend = "running";
const say = () => {
  notice.textContent =
    link === "reconnecting"
      ? "Reconnecting. Changes will show once the connection is back."
      : backend === "stopped"
        ? `${bb.app.name} is starting again. Changes will show once it is back.`
        : "";
};
bb.onState((state) => {
  link = state;
  say();
});
notes.onBackend((state) => {
  backend = state;
  say();
});

form.querySelector("button").disabled = false;
await start();
