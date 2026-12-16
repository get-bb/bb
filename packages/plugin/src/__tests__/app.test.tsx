// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  definePlugin,
  Outlet,
  useMutation,
  useObserve,
  useObserveKeys,
  useRefresh,
  useService,
} from "../app.js";
import { defineService, method, Shell, slot, state } from "../index.js";
import { fakeService } from "../testing/index.js";
import { loadPluginApp, renderSlot } from "../testing/app.js";

const Notes = defineService("notes", {
  title: state({ id: z.string(), output: z.string() }),
  rename: method({ id: z.string(), input: z.string(), output: z.null() }),
});
const NotesView = defineService(
  "notes/view",
  { footer: slot<{ noteId: string }>() },
  { on: "app" },
);

function Title() {
  const notes = useService(Notes);
  const title = useObserve(notes.title("n1"));
  const { refresh } = useRefresh();
  const rename = useMutation(notes.rename, {
    optimistic(predict, noteId, next) {
      predict(notes.title(noteId), () => next);
    },
  });
  return (
    <>
      <h1>{"data" in title ? title.data : "Loading"}</h1>
      {title.status === "error" ? <p>{title.error.message}</p> : null}
      <p>{`${rename.pending.length} pending`}</p>
      {rename.error ? <p>{rename.error.message}</p> : null}
      <button
        onClick={() => void rename.run("n1", "Predicted").catch(() => {})}
      >
        Rename
      </button>
      <button onClick={() => refresh(notes.title("n1"))}>Refresh</button>
      <Outlet of={NotesView} slot="footer" props={{ noteId: "n1" }}>
        No footer
      </Outlet>
    </>
  );
}
function Page() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(!open)}>Toggle</button>
      {open ? <Title /> : null}
    </>
  );
}
const app = await loadPluginApp(
  definePlugin({
    inject: [Shell, Notes],
    provides: [NotesView],
    apply({ shell }) {
      shell.homepageSection.add({
        id: "notes",
        title: "Notes",
        component: Page,
      });
    },
  }),
  { pluginId: "notes" },
);
const render = (notes: ReturnType<typeof fakeService<typeof Notes>>) =>
  renderSlot(
    app.homepageSections[0]!,
    { projectId: null },
    { services: [notes] },
  );

afterEach(cleanup);

describe("app services", () => {
  it("shows a state, reads it again on refresh, and draws the slot's fallback", async () => {
    let title = "First";
    const notes = fakeService(Notes, { title: () => title });
    const view = render(notes);
    await screen.findByText("First");
    screen.getByText("No footer");
    title = "Second";
    notes.refresh("title", "n1");
    await view.settled();
    await screen.findByText("Second");
    title = "Third";
    fireEvent.click(screen.getByText("Refresh"));
    await screen.findByText("Third");
  });

  it("keeps the last value when a later read fails", async () => {
    const title = vi.fn(() => "First");
    const notes = fakeService(Notes, { title });
    const view = render(notes);
    await screen.findByText("First");
    title.mockImplementation(() => {
      throw new Error("Offline");
    });
    notes.refresh("title", "n1");
    await view.settled();
    await screen.findByText("Offline");
    screen.getByText("First");
  });

  it("shows the last value at once when a view comes back", async () => {
    const reads: ((title: string) => void)[] = [];
    render(
      fakeService(Notes, {
        title: () => new Promise<string>((resolve) => reads.push(resolve)),
      }),
    );
    await waitFor(() => expect(reads).toHaveLength(1));
    reads[0]!("First");
    await screen.findByText("First");
    fireEvent.click(screen.getByText("Toggle"));
    fireEvent.click(screen.getByText("Toggle"));
    screen.getByText("First");
    await waitFor(() => expect(reads).toHaveLength(2));
    reads[1]!("Second");
    await screen.findByText("Second");
  });

  it("predicts a change and takes it back when the call fails", async () => {
    let fail!: (error: Error) => void;
    render(
      fakeService(Notes, {
        title: () => "First",
        rename: () => new Promise<null>((_resolve, reject) => (fail = reject)),
      }),
    );
    await screen.findByText("First");
    fireEvent.click(screen.getByText("Rename"));
    await screen.findByText("Predicted");
    screen.getByText("1 pending");
    fail(new Error("Not allowed"));
    await screen.findByText("First");
    await screen.findByText("Not allowed");
    screen.getByText("0 pending");
  });

  it("names the field when a fake breaks the contract", async () => {
    render(fakeService(Notes, { title: () => 1 as never }));
    await screen.findByText(/output validation failed: .*string/u);
  });
});

it("reads only new keys when the list of keys changes", async () => {
  const Git = defineService("git", {
    status: state({
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.string()),
      keyTags: () => [],
    }),
  });
  function Rows() {
    const [keys, setKeys] = useState(["a"]);
    const { data } = useObserveKeys(useService(Git).status, keys);
    return (
      <>
        <p>{keys.map((key) => data[key] ?? "none").join(" ")}</p>
        <button onClick={() => setKeys(["a", "b"])}>More</button>
      </>
    );
  }
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Shell, Git],
      apply({ shell }) {
        shell.homepageSection.add({
          id: "git",
          title: "Git",
          component: Rows,
        });
      },
    }),
    { pluginId: "git" },
  );
  const reads: string[][] = [];
  const git = fakeService(Git, {
    status({ keys }) {
      reads.push(keys);
      return Object.fromEntries(keys.map((key) => [key, key + reads.length]));
    },
  });
  renderSlot(
    plugin.homepageSections[0]!,
    { projectId: null },
    { services: [git] },
  );
  await screen.findByText("a1");
  fireEvent.click(screen.getByText("More"));
  await screen.findByText("a1 b2");
  git.refresh("status", { keys: ["b"] });
  await screen.findByText("a1 b3");
  git.refresh("status");
  await screen.findByText("a4 b4");
  expect(reads).toEqual([["a"], ["b"], ["b"], ["a", "b"]]);
});
