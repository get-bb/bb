/*! The small helpers a page written without React wants, from bb box, beside bb-box.css: making
   elements, times in words, a form that waits, and a dialog that asks. Do not edit it; replace it with a newer
   copy. MIT. */

/**
 * An element: `el("li", { class: "bb-row", "data-id": note.id }, child, "words")`. Attributes are
 * set as written (`class`, `aria-label`, `data-*`); one whose name begins `on` is a listener
 * (`onclick`); `true` sets an attribute with no value, and `false`, `null` and `undefined` leave
 * it out. Children are elements or strings (set as text, never read as HTML); `false`, `null` and
 * `undefined` are skipped, so `mine && editButton` reads as it should.
 */
export const el = (tag, attributes = {}, ...children) => {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === null || value === undefined) continue;
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(
    ...children.filter(
      (child) => child !== false && child !== null && child !== undefined,
    ),
  );
  return element;
};

/**
 * Runs `work` while a form waits: its buttons are disabled meanwhile, so a second press does not
 * send it again, and it is marked `aria-busy`. Resolves or rejects as `work` does.
 */
export const busy = async (form, work) => {
  const buttons = [...form.querySelectorAll("button")].filter(
    (button) => !button.disabled,
  );
  for (const button of buttons) button.disabled = true;
  form.setAttribute("aria-busy", "true");
  try {
    return await work();
  } finally {
    for (const button of buttons) button.disabled = false;
    form.removeAttribute("aria-busy");
  }
};

/**
 * Whether a key press is Ctrl+Enter (⌘+Enter on a Mac): in a field of several lines, where Enter
 * makes a new line, the way to send the form.
 */
export const isSend = (event) =>
  event.key === "Enter" && (event.ctrlKey || event.metaKey);

const minute = 60 * 1000;
const day = 24 * 60 * minute;
const startOfDay = (at) => new Date(at).setHours(0, 0, 0, 0);

/**
 * When `at` (milliseconds since 1970) was, in the words a person uses: "just now", "5 minutes
 * ago", "2 hours ago", "yesterday", "Dec 4", and "Dec 4, 2025" in another year. A time a little
 * ahead of this clock is "just now".
 */
export const inWords = (at, now = Date.now()) => {
  const minutes = Math.floor((now - at) / minute);
  if (minutes < 1) return "just now";
  if (minutes < 60)
    return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  if (startOfDay(at) === startOfDay(startOfDay(now) - day / 2))
    return "yesterday";
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
};

/** Every <time> `when` made, kept in words as the clock moves on: once a minute is enough. */
let keeping;
const keepCurrent = () => {
  keeping ??= setInterval(() => {
    for (const time of document.querySelectorAll("time[data-at]"))
      time.textContent = inWords(Number(time.dataset.at));
  }, 30 * 1000);
};

/**
 * A <time> that says when `at` was in words ("2 hours ago") and keeps saying it as time passes;
 * the date and hour in full when it is pointed at.
 */
export const when = (at) => {
  keepCurrent();
  const date = new Date(at);
  return el(
    "time",
    {
      datetime: date.toISOString(),
      title: date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
      "data-at": at,
    },
    inWords(at),
  );
};

/**
 * Asks before something is done that cannot be undone, in a dialog of the page, and does it:
 *
 *   const deleted = await ask({
 *     title: "Delete this note?",
 *     text: "It is deleted for everyone. This cannot be undone.",
 *     action: "Delete",
 *     run: () => notes.call("delete", { id }),
 *   });
 *
 * Cancel has the focus at first, so that Enter does nothing harmful. `run` is the doing: while it
 * runs the buttons wait; if it fails, its message is said in the dialog, which stays open to be
 * tried again or cancelled; once it is done the dialog closes. Resolves to whether it was done.
 * Escape, Cancel and a click outside close it while nothing runs. Focus goes back to where it
 * was, if that is still in the page. `danger: false` makes the button ink, for a question that
 * destroys nothing.
 */
export const ask = ({ title, text, action, danger = true, run }) =>
  new Promise((resolve) => {
    const back = document.activeElement;
    const id = `bb-ask-${Math.random().toString(36).slice(2)}`;
    let running = false;
    let done = false;
    const refusal = el("p", { class: "bb-refusal", role: "alert" });
    const cancel = el(
      "button",
      { type: "button", class: "bb-quiet", onclick: () => dialog.close() },
      "Cancel",
    );
    const go = el(
      "button",
      { type: "button", class: danger ? "bb-danger" : "bb-primary" },
      action,
    );
    const dialog = el(
      "dialog",
      {
        class: "bb-dialog",
        role: "alertdialog",
        "aria-labelledby": `${id}-title`,
        "aria-describedby": `${id}-text`,
      },
      el(
        "div",
        { class: "bb-dialog-body" },
        el("h2", { id: `${id}-title` }, title),
        el("p", { id: `${id}-text`, class: "bb-muted" }, text),
        refusal,
      ),
      el("div", { class: "bb-actions" }, cancel, go),
    );
    const wait = (yes) => {
      running = yes;
      cancel.disabled = yes;
      go.disabled = yes;
      dialog.setAttribute("aria-busy", String(yes));
    };
    go.addEventListener("click", async () => {
      wait(true);
      refusal.textContent = "";
      try {
        await run();
        done = true;
        dialog.close();
      } catch (error) {
        refusal.textContent = error.message;
        wait(false);
        go.focus();
      }
    });
    // Escape, while nothing runs; a click on the backdrop (the dialog element itself, outside
    // its content box) as Cancel.
    dialog.addEventListener("cancel", (event) => {
      if (running) event.preventDefault();
    });
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog || running) return;
      const box = dialog.getBoundingClientRect();
      const outside =
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom;
      if (outside) dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (back instanceof HTMLElement && back.isConnected) back.focus();
      resolve(done);
    });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
