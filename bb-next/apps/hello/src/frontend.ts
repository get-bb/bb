/**
 * Hello's frontend: the greeting and who you are, a form to change the greeting, and what the
 * sandbox did. Two routes, `/` and `/sandbox`, kept in memory and told to the shell.
 */
import { BbError, connect } from "@bb-next/app-kit/frontend";
import type { HelloApi } from "./api.ts";

const bb = await connect();
const hello = bb.api<HelloApi>("app.bb.hello");
const page = document.getElementById("page")!;

const element = (tag: string, text = "", attributes: Record<string, string> = {}) => {
  const node = document.createElement(tag);
  node.textContent = text;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
};

const sandboxReport = () => {
  let storage: string;
  try {
    localStorage.setItem("probe", "1");
    storage = "allowed (it should not be)";
  } catch (error) {
    storage = `blocked (${(error as Error).name})`;
  }
  return [`Origin: ${self.origin}`, `localStorage: ${storage}`];
};

const showGreeting = async () => {
  const [{ greeting }, me] = await Promise.all([
    hello.call("greeting", {}),
    hello.call("whoami", {}),
  ]);
  const heading = element("h1", greeting, { id: "greeting" });
  const who = element("p", `You are ${me.name} (${me.role}).`);
  const form = element("form");
  const input = element("input", "", { name: "greeting", "aria-label": "New greeting" });
  const error = element("p", "", { class: "error", role: "alert" });
  form.append(input, " ", element("button", "Change the greeting", { type: "submit" }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "";
    try {
      const result = await hello.call("greet", { greeting: (input as HTMLInputElement).value });
      heading.textContent = result.greeting;
    } catch (failure) {
      error.textContent =
        failure instanceof BbError ? `${failure.name}: ${failure.message}` : String(failure);
    }
  });
  page.replaceChildren(heading, who, form, error);
};

const show = async (path: string) => {
  if (path === "/sandbox") {
    page.replaceChildren(
      element("h1", "Sandbox"),
      ...sandboxReport().map((line) => element("p", line)),
    );
    bb.setTitle("Hello: sandbox");
  } else {
    await showGreeting();
    bb.setTitle("Hello");
  }
};

for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-route]")) {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    const path = link.dataset["route"]!;
    bb.navigate(path);
    void show(path);
  });
}
bb.onNavigate((path) => void show(path));
await show(bb.path === "/sandbox" ? "/sandbox" : "/");
