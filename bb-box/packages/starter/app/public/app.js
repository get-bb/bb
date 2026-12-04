// The page. It runs in a sandboxed frame inside the shell: it gets who is signed in and a token
// from the shell (app-kit's `connect`), and calls the backend's operations through the platform.
import { connect } from "./vendor/app-kit-frontend.js";

const bb = await connect();
// The API by its name in api.json.
const notes = bb.api("app.local.notes");

// Light or dark as the shell is.
const theme = (name) => (document.documentElement.dataset.theme = name);
bb.onTheme(theme);

document.getElementById("who").textContent = `Signed in as ${bb.me.name}.`;
const list = document.getElementById("notes");
const form = document.getElementById("add");
const refusal = document.getElementById("refusal");

const row = (note) => {
  const item = document.createElement("li");
  item.className = "bb-row";
  const text = document.createElement("div");
  text.className = "bb-row-text";
  const words = document.createElement("span");
  words.textContent = note.text;
  const by = document.createElement("span");
  by.className = "bb-muted";
  by.textContent = `${note.by}, ${new Date(note.at).toLocaleString()}`;
  text.append(words, by);
  item.append(text);
  return item;
};

const show = async () => {
  const { notes: all } = await notes.call("list", {});
  if (all.length === 0) {
    const empty = document.createElement("li");
    empty.className = "bb-empty";
    empty.textContent = "No notes yet.";
    list.replaceChildren(empty);
  } else {
    list.replaceChildren(...all.map(row));
  }
};

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  refusal.textContent = "";
  try {
    await notes.call("add", { text: form.elements.text.value });
    form.reset();
    await show();
  } catch (error) {
    // A BbError: `name` is the error api.json declares (or the platform's), `message` the words.
    refusal.textContent = error.message;
  }
});

show().catch((error) => (refusal.textContent = error.message));
