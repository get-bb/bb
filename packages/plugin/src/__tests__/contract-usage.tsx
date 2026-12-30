// A plugin that scripts/contracts.mjs compiles against each release. It covers the
// functions whose types follow from what a plugin passes: two versions of those
// can't be compared without a call. A line that compiled for a release has to
// compile for the next one, so add lines here, and don't change or remove any.
import {
  component,
  defineService,
  event,
  hook,
  method,
  reactHook,
  Shell,
  slot,
  state,
  Threads,
} from "@get-bb/plugin";
import * as Bb from "@get-bb/plugin";
import * as App from "@get-bb/plugin/app";
import * as Host from "@get-bb/plugin/host";
import * as Server from "@get-bb/plugin/server";
import * as Ui from "@get-bb/plugin/ui";
import { z } from "zod";

const Notes = defineService("notes", {
  list: state({ output: z.array(z.string()) }),
  add: method({ input: z.object({ text: z.string() }), output: z.null() }),
  added: event(z.object({ text: z.string() })),
});
const Tags = defineService("tags", {
  of: method({ id: z.string(), output: z.array(z.string()) }),
});
const Files = defineService(
  "notes/files",
  { read: method({ input: z.string(), output: z.string() }) },
  { on: "host" },
);
const NotesView = defineService(
  "notes/view",
  { footer: slot<{ noteId: string }>(), header: slot() },
  { on: "app" },
);

export const server = Server.definePlugin({
  inject: [Threads, Files],
  optional: [Tags],
  provides: [Notes],
  apply(ctx) {
    const rows: string[] = [];
    const notes = ctx.provide(Notes, {
      list: async () => rows,
      async add({ text }) {
        rows.push(text.trim());
        notes.refresh("list");
        void notes.emit("added", { text });
        await ctx.threads.get("thr_1");
        const file: string = await ctx.notesFiles.read("host_1", "a.md");
        rows.push(file);
        return null;
      },
    });
    ctx.inject([Tags], ({ tags }) => {
      void tags.of("n1").then((found: string[]) => rows.push(...found));
    });
  },
});
export const small = Server.definePlugin({ apply() {} });

const Gate = defineService("gate", {
  find: hook({ input: z.string(), output: z.string().nullable() }),
  render: hook({ waterfall: true, input: z.string(), output: z.string() }),
});
export const asks = Server.definePlugin({
  provides: [Gate],
  async apply(ctx) {
    const gate = ctx.provide(Gate, {});
    const first: string | undefined = await gate.serial("find", "a");
    const all: (string | null)[] = await gate.parallel("find", "a");
    const page: string = await gate.waterfall("render", "a", () => "page");
    const by: string[] = gate.listeners("find").map(({ plugin }) => plugin);
    ctx.log.info([first, ...all, page, ...by].join());
  },
});
export const answers = Server.definePlugin({
  inject: [Gate, Notes],
  apply(ctx) {
    ctx.on("gate/find", (input) => input.trim() || null);
    ctx.on("gate/render", async (input, next) => input + (await next()));
    ctx.once("notes/added", ({ text }) => ctx.log.info(text.trim()));
  },
});

export const host = Host.definePlugin({
  provides: [Files],
  apply(ctx) {
    ctx.provide(Files, { read: async (path) => path.toUpperCase() });
  },
});

const NotesTab = {
  id: "notes",
  context: { kind: "thread" },
  availability: "fixed",
  target: {
    validate: (value: Ui.JsonValue): value is { line: number } =>
      typeof value === "object",
  },
} as const;
function Page() {
  const notes = App.useService(Notes);
  const list = App.useObserve(notes.list());
  const tags = App.useOptionalService(Tags);
  const target = Bb.Workspace.useTabTarget(NotesTab);
  const names: readonly string[] = list.data ?? [];
  return (
    <button
      onClick={() => {
        void notes.add({ text: "one" });
        void tags?.of("n1").then((found: string[]) => found.length);
      }}
    >
      {names.join(", ")}
      <App.Outlet of={NotesView} slot="footer" props={{ noteId: "n1" }} />
      <App.Outlet of={NotesView} slot="header" />
      {target?.target.line}
    </button>
  );
}
const NotesParts = defineService(
  "notes/parts",
  {
    Chip: component<{ noteId: string }>(),
    useNote: reactHook<(id: string) => string | null>(),
  },
  { on: "app" },
);
export const Borrowed = () => {
  const line: number | undefined =
    Bb.Workspace.useTabTarget(NotesTab)?.target.line;
  const text: string | null = NotesParts.useNote("n1");
  return (
    <Bb.Ui.InfoList
      items={[text ?? "n" + line]}
      getKey={(id) => id}
      renderItem={(id) => <NotesParts.Chip noteId={id} />}
    />
  );
};
export const parts = App.definePlugin({
  provides: [NotesParts],
  apply(ctx) {
    ctx.provide(NotesParts, {
      Chip: ({ noteId }) => <b>{noteId}</b>,
      useNote: (id) => id,
    });
  },
});
export const app = App.definePlugin({
  inject: [Shell, Notes],
  optional: [Tags],
  provides: [NotesView],
  apply(ctx) {
    ctx.shell.homepageSection.add({
      id: "notes",
      title: "Notes",
      component: Page,
    });
    ctx.on("notes/added", ({ text }) => {
      ctx.log.info(text.trim());
    });
    ctx
      .provide(NotesView, {} as never)
      .header.add({ id: "own", component: () => null });
  },
});
