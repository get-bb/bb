/**
 * Do Code's own: a plugin's manifest (`packages/plugin/src/manifest.ts`), as far as the
 * settings page reads it, and the two sentences it makes of one: what the plugin adds, and
 * what it may do.
 */
export interface PluginManifest {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly version?: string;
  readonly core?: boolean;
  readonly skills?: ReadonlyArray<string>;
  readonly permissions?: {
    readonly agent?: ReadonlyArray<string>;
    readonly context?: "none" | "read" | "rewrite";
    readonly threads?: "none" | "titles" | "read" | "write";
    readonly computer?: "none" | "fs" | "exec";
    readonly models?: boolean | ReadonlyArray<string>;
    readonly egress?: ReadonlyArray<string | { readonly fromSetting: string }>;
    readonly secrets?: Readonly<Record<string, { readonly host: string }>>;
    readonly storage?: string;
  };
  readonly contributes?: {
    readonly tools?: "dynamic" | ReadonlyArray<unknown>;
    readonly hooks?: ReadonlyArray<unknown>;
    readonly wraps?: ReadonlyArray<unknown>;
    readonly sections?: ReadonlyArray<unknown>;
    readonly operations?: ReadonlyArray<unknown>;
    readonly routes?: ReadonlyArray<unknown>;
    readonly events?: ReadonlyArray<string | { readonly name: string; readonly of?: string }>;
    readonly themes?: ReadonlyArray<unknown>;
    readonly ui?: ReadonlyArray<{ readonly slot: string; readonly label?: string }>;
    readonly rows?: ReadonlyArray<unknown>;
  };
}

const some = (list: ReadonlyArray<unknown> | undefined, one: string, many: string) =>
  list === undefined || list.length === 0
    ? null
    : list.length === 1
      ? `1 ${one}`
      : `${list.length} ${many}`;

/** What it adds to the agent and the app, from `contributes` and what was installed with it. */
export function manifestAdds(
  manifest: PluginManifest,
  extras: { readonly skills?: ReadonlyArray<string>; readonly frames?: ReadonlyArray<string> } = {},
): string {
  const adds = manifest.contributes ?? {};
  const parts = [
    adds.tools === "dynamic" ? "tools it chooses as it runs" : some(adds.tools, "tool", "tools"),
    some(adds.sections, "section of the agent's prompt", "sections of the agent's prompt"),
    some(adds.hooks, "hook on the agent's tools", "hooks on the agent's tools"),
    some(adds.wraps, "wrap around the model", "wraps around the model"),
    some(extras.skills, "skill", "skills"),
    some(adds.ui, "thing in the app", "things in the app"),
    some(extras.frames, "page of its own", "pages of its own"),
    some(adds.themes, "theme", "themes"),
    some(adds.rows, "kind of row in a thread", "kinds of row in a thread"),
    some(adds.operations, "operation of its own", "operations of its own"),
    some(adds.routes, "address anyone can call", "addresses anyone can call"),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? "Nothing listed" : parts.join(", ");
}

/** Everything its manifest lets it do; a plugin can do nothing else. */
export function manifestMay(manifest: PluginManifest): string {
  const may = manifest.permissions ?? {};
  const hosts = (may.egress ?? []).map((host) =>
    typeof host === "string"
      ? host === "*"
        ? "any public host"
        : host
      : `a host typed into its "${host.fromSetting}" setting`,
  );
  const secrets = Object.entries(may.secrets ?? {}).map(
    ([name, use]) => `${name} (sent to ${use.host})`,
  );
  const parts = [
    may.context === "read" ? "read the messages sent to the model" : null,
    may.context === "rewrite" ? "read and rewrite the messages sent to the model" : null,
    may.threads === "titles" ? "see threads' titles" : null,
    may.threads === "read" ? "read threads" : null,
    may.threads === "write" ? "read and write threads" : null,
    may.computer === "fs" ? "read and write files on machines" : null,
    may.computer === "exec" ? "read and write files and run commands on machines" : null,
    may.models === true
      ? "spend the workspace's model budget"
      : Array.isArray(may.models) && may.models.length > 0
        ? `spend the workspace's model budget (${may.models.join(", ")})`
        : null,
    hosts.length > 0 ? `reach ${hosts.join(", ")}` : null,
    secrets.length > 0 ? `use the secrets ${secrets.join(", ")}` : null,
    may.storage !== undefined ? `store up to ${may.storage}` : null,
    (manifest.contributes?.events ?? []).length > 0 ? "hear what happens in threads" : null,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? "Nothing beyond what it adds" : parts.join("; ");
}
