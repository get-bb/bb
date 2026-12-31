import {
  v1Api,
  v1AppExports,
  v1Hooks,
  v1RootExports,
  v1ServerExports,
} from "../../plugin/src/internal/v1-api.ts";

const groups = [
  ["Server", "bb."],
  ["Calls to bb", "bb.sdk."],
  ["App", "app."],
  ["Machine", "host."],
];
const code = (text) => "`" + text + "`";

function row([name, { to, note }]) {
  const now = !note
    ? code(to.startsWith("call.") ? to : "ctx." + to)
    : note.startsWith("ctx.on(")
      ? code(note)
      : note;
  return `| ${code(name)} | ${now} |`;
}

function table(title, columns, rows) {
  return [
    `## ${title}`,
    "",
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows,
    "",
  ].join("\n");
}

export function renderRenamedIndex() {
  const calls = Object.entries(v1Api);
  const owner = (name) =>
    groups
      .filter(([, prefix]) => name.startsWith(prefix))
      .sort(([, left], [, right]) => right.length - left.length)[0][0];
  const same = (name, { to, note }) =>
    !note && name.replace(/^bb\.(?:sdk\.)?/u, "") === to;
  const exports = Object.entries({
    ...v1ServerExports,
    ...v1AppExports,
    ...Object.fromEntries(
      Object.entries(v1RootExports).map(([name, to]) => [
        name,
        `${to} from @get-bb/plugin`,
      ]),
    ),
  });
  return {
    filename: "renamed-api-index.md",
    content: [
      "# V1 names in the new API preview",
      "",
      "Each call of the V1 plugin API (`bb.*`, `app.*`) and its name in `@get-bb/plugin`.",
      "A call that is not here has the same name: `bb.log.info` is `ctx.log.info`,",
      "and `bb.sdk.threads.send` is `ctx.threads.send`. Methods take the ID first.",
      "",
      ...groups.map(([title]) =>
        table(
          title,
          ["V1", "`@get-bb/plugin`"],
          calls
            .filter(
              ([name, call]) => owner(name) === title && !same(name, call),
            )
            .map(row),
        ),
      ),
      "`call` is the second argument of each member that a host entry provides.",
      "",
      table(
        "Hooks",
        ["V1", "`@get-bb/plugin`"],
        Object.entries(v1Hooks).map(
          ([name, to]) => `| ${code(name)} | ${code(`ctx.on("${to}", …)`)} |`,
        ),
      ),
      "The event `thread.idle` is `threads/idle`, and the others follow it: the service,",
      "then what happened. `ctx.on` accepts only events of the services in `inject`.",
      "",
      table(
        "Exports",
        ["V1", "`@get-bb/plugin`"],
        exports.map(([name, to]) => `| ${code(name)} | ${code(to)} |`),
      ),
      "`Ui.Icon` and the others with a service in front come from that service: import",
      "`Ui` from `@get-bb/plugin` and add it to the `inject` of the app entry.",
      "",
      "Other exports of `@get-bb/plugin-sdk/app` are in `@get-bb/plugin/ui`, without",
      "the `experimental_` or `Experimental` in front.",
      "",
    ].join("\n"),
  };
}
