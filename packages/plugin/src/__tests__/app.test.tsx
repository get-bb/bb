// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import {
  definePlugin,
  Outlet,
  useMutation,
  useObserve,
  useEvent,
  useObserveKeys,
  useRefresh,
  useService,
} from "../app.js";
import {
  defineService,
  event,
  method,
  Shell,
  slot,
  state,
  type StreamSnapshot,
} from "../index.js";
import { slot as dataSlot } from "../experimental.js";
import { useSlotEntries, type SlotEntry } from "../experimental-ui.js";
import { fakeService } from "../testing/index.js";
import { addedTo, loadPluginApp, renderSlot } from "../testing/app.js";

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
      <button onClick={() => void refresh(notes.title("n1"))}>Refresh</button>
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

it("knows the plugin by the services it provides", async () => {
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Shell],
      provides: [NotesView],
      apply(ctx) {
        ctx.provide(NotesView, {});
        ctx.shell.homepageSection.add({
          id: "notes",
          title: ctx.pluginId,
          component: () => (
            <Outlet of={NotesView} slot="footer" props={{ noteId: "n1" }}>
              No footer
            </Outlet>
          ),
        });
      },
    }),
  );
  expect(plugin.homepageSections[0]!.title).toBe("notes");
  renderSlot(plugin.homepageSections[0]!, { projectId: null });
  screen.getByText("No footer");
});

it("says which list a service is missing from", async () => {
  const load = loadPluginApp(
    definePlugin({
      apply: (ctx) => ctx.provide(NotesView as never, {} as never),
    }),
    { pluginId: "notes" },
  );
  await expect(load).rejects.toThrow(
    'Cannot provide "notes/view". Add it to this entry\'s provides.',
  );
});

it("types a snapshot's value in every state", () => {
  const check = (title: StreamSnapshot<string>) => {
    if (title.data === undefined)
      expectTypeOf(title.status).toEqualTypeOf<"loading" | "error">();
    else expectTypeOf(title.data).toEqualTypeOf<string>();
  };
  expect(check).toBeTypeOf("function");
});

it("keeps the name that a slot had before", async () => {
  const Diff = defineService(
    "git/diff",
    { actions: slot({ alias: "diff-actions" }) },
    { on: "app" },
  );
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Diff],
      apply({ gitDiff }) {
        gitDiff.actions.add({ id: "link", component: () => null });
      },
    }),
    { pluginId: "links" },
  );
  expect(addedTo(plugin, Diff, "actions")).toMatchObject([
    { id: "link", target: "git:diff-actions" },
  ]);
});

it("reads only new keys when the list of keys changes", async () => {
  const Git = defineService("git", {
    status: state({
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.string()),
      keyTags: () => [],
    }),
    set: method({ id: z.string(), input: z.string() }),
    pushed: event(z.object({ branch: z.string() })),
  });
  function Rows() {
    const [keys, setKeys] = useState(["a"]);
    const { status } = useService(Git);
    const { data } = useObserveKeys(status, keys);
    const { data: count } = useObserveKeys(status, keys, {
      select: (entries) => Object.keys(entries).length,
    });
    const set = useMutation(useService(Git).set, {
      optimistic(predict, id, value) {
        predict(status({ keys: [id] }), () => ({ [id]: value }));
      },
    });
    useEvent(Git, "pushed", ({ branch }) => setKeys([branch]));
    const { refresh, refreshing } = useRefresh(status({ keys: ["a"] }));
    return (
      <>
        <p>{keys.map((key) => data[key] ?? "none").join(" ")}</p>
        <p>{`${count} rows`}</p>
        <button onClick={() => void set.run("a", "soon").catch(() => {})}>
          Set
        </button>
        <button onClick={() => setKeys(["a", "b"])}>More</button>
        <button onClick={() => void refresh()}>
          {refreshing ? "Reading" : "Read a"}
        </button>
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
  let refuse!: (error: Error) => void;
  const git = fakeService(Git, {
    set: () => new Promise<void>((_, reject) => (refuse = reject)),
    status({ keys }) {
      reads.push(keys);
      return Object.fromEntries(keys.map((key) => [key, key + reads.length]));
    },
  });
  const view = renderSlot(
    plugin.homepageSections[0]!,
    { projectId: null },
    { services: [git] },
  );
  await screen.findByText("a1");
  screen.getByText("1 rows");
  fireEvent.click(screen.getByText("More"));
  await screen.findByText("a1 b2");
  git.refresh("status", { keys: ["b"] });
  await screen.findByText("a1 b3");
  git.refresh("status");
  await screen.findByText("a4 b4");
  fireEvent.click(await screen.findByText("Read a"));
  await screen.findByText("Reading");
  await screen.findByText("a5 b4");
  await screen.findByText("Read a");
  fireEvent.click(screen.getByText("Set"));
  await screen.findByText("soon b4");
  refuse(new Error("Not allowed"));
  await screen.findByText("a5 b4");
  await view.emitRealtime("svc.git.pushed", { branch: "b" });
  await screen.findByText("b4");
  screen.getByText("1 rows");
  expect(reads).toEqual([["a"], ["b"], ["b"], ["a", "b"], ["a"]]);
});

it("gives a replacement the owner's props and the original part", async () => {
  const Board = defineService(
    "board/view",
    {
      card: slot<{ taskId: string }>({ replaceable: { title: "Card" } }),
    },
    { on: "app" },
  );
  const replacing = await loadPluginApp(
    definePlugin({
      inject: [Board],
      apply({ boardView }) {
        boardView.card.add({
          id: "card",
          title: "Compact card",
          component: ({ taskId, Original }) => (
            <p>
              {taskId}: <Original />
            </p>
          ),
        });
        expect(() =>
          // @ts-expect-error Settings needs a title
          boardView.card.add({ id: "b", component: () => null }),
        ).toThrow("needs a title");
      },
    }),
  );
  const [card] = addedTo(replacing, Board, "card");
  renderSlot(card!, { taskId: "T-1", Original: () => <b>original</b> });
  expect(screen.getByText("original").parentElement?.textContent).toBe(
    "T-1: original",
  );
});

it("types an entry's data, and shows it to a test", async () => {
  const Book = defineService(
    "book",
    { chapter: dataSlot<{ page: number }, { label: string }>() },
    { on: "app" },
  );
  const plugin = await loadPluginApp(
    definePlugin({
      inject: [Book],
      apply({ book }) {
        book.chapter.add({
          id: "one",
          data: { label: "One" },
          component: ({ page }) => <p>{`Page ${page}`}</p>,
        });
        expect(() =>
          // @ts-expect-error The slot asks for data
          book.chapter.add({ id: "two", component: () => null }),
        ).toThrow('"book.chapter" entry "two" needs data');
      },
    }),
  );
  const [chapter] = addedTo(plugin, Book, "chapter");
  expect(chapter!.data).toEqual({ label: "One" });
  expectTypeOf(chapter!.data).toEqualTypeOf<{ label: string }>();
  expectTypeOf(useSlotEntries<typeof Book, "chapter">).returns.toEqualTypeOf<
    readonly SlotEntry<{ label: string }>[]
  >();
  renderSlot(chapter!, { page: 4 });
  screen.getByText("Page 4");
});
