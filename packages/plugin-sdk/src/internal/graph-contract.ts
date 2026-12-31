// Runtime half of a @get-bb/plugin contract: names, wire methods and call
// envelopes. The server, the app and machine workers all use this one mapping.
import type {
  PluginAccess,
  PluginRpcAccess,
  PluginRpcContract,
  StandardSchemaV1,
  StandardSchemaV1Issue,
} from "../rpc-contract.js";

/** An RPC method from V1 that a member keeps answering. */
export interface GraphAlias {
  readonly method: string;
  /** The field of the V1 input that holds the id. */
  readonly id?: string;
  readonly discoverable?: boolean;
}
export interface GraphMember {
  readonly kind:
    | "method"
    | "state"
    | "event"
    | "hook"
    | "slot"
    | "local"
    | "component"
    | "reactHook";
  readonly id?: StandardSchemaV1;
  readonly input?: StandardSchemaV1;
  readonly output?: StandardSchemaV1;
  readonly payload?: StandardSchemaV1;
  readonly description?: string;
  /** Who else may use it. Only the owner of the bb without one. */
  readonly access?: PluginAccess;
  readonly tags?: (value: {
    readonly id: unknown;
    readonly input: unknown;
    readonly output: unknown;
  }) => readonly string[];
  /** Set when the value is a record that callers follow one key at a time. */
  readonly keyTags?: (key: string) => readonly string[];
  readonly retryable?: boolean;
  /** A hook whose listeners get `next` and wrap the ones after them. */
  readonly waterfall?: boolean;
  readonly alias?: string | GraphAlias;
  /** A slot that shows one plugin at a time, or its owner's own part. */
  readonly replaceable?: {
    readonly title: string;
    readonly description?: string;
  };
  /** A slot whose entries carry data for the owner to read. */
  readonly carriesData?: boolean;
  /** A core member: bb validates it at its own boundary. */
  readonly native?: boolean;
}
export interface GraphService {
  readonly id: string;
  readonly on: "server" | "app" | "host";
  /** MAJOR.MINOR. A service of bb has none. */
  readonly version?: string;
  readonly core?: boolean;
  readonly description?: string;
  readonly members: Readonly<Record<string, GraphMember>>;
}

const wirePrefix = "svc.";

/** The plugin that a contract is named after. Any plugin may provide it. */
export function serviceOwner(serviceId: string): string {
  const slash = serviceId.indexOf("/");
  return slash === -1 ? serviceId : serviceId.slice(0, slash);
}

export function wireMethod(serviceId: string, member: string): string {
  return wirePrefix + serviceId.replace("/", ".") + "." + member;
}

export function parseWireMethod(
  method: string,
): { service: string; member: string } | null {
  if (!method.startsWith(wirePrefix)) return null;
  const parts = method.slice(wirePrefix.length).split(".");
  const member = parts.pop();
  if (!member || parts.length < 1 || parts.length > 2) return null;
  return { service: parts.join("/"), member };
}

/** The cache tag behind a name from a state's `tags`. */
export function stateTag(serviceId: string, tag: string): string {
  return wireMethod(serviceId, "tag") + ":" + tag;
}

/** The names that a state gives one value. */
export function valueTags(
  { id, input, tags }: GraphMember,
  packed: unknown,
  output: unknown,
): readonly string[] {
  if (!tags) return [];
  const [first, second] =
    id && input
      ? [(packed as { id: unknown }).id, (packed as { input?: unknown }).input]
      : [packed, packed];
  return tags({
    id: id ? first : undefined,
    input: input ? second : undefined,
    output,
  });
}

/** The names on one entry of a state with `keyTags`. */
export function entryTags(service: GraphService, name: string) {
  const { keyTags } = service.members[name]!;
  return (key: string): readonly string[] => [
    "stream:" + wireMethod(service.id, name),
    ...(keyTags?.(key) ?? []).map((tag) => stateTag(service.id, tag)),
  ];
}

export function slotName(service: GraphService, member: string) {
  const alias = service.members[member]?.alias;
  if (typeof alias === "string") return alias;
  const suffix = service.id.slice(serviceOwner(service.id).length + 1);
  return suffix ? `${suffix}_${member}` : member;
}
/** Where contributions to a plugin's slot are stored. */
export function slotTarget(service: GraphService, member: string) {
  return `${serviceOwner(service.id)}:${slotName(service, member)}`;
}
/** Where an app service's local members are stored. */
export const localKey = (service: GraphService) =>
  `${serviceOwner(service.id)}:${slotName(service, "app")}` as const;

/** A component or a hook that others use straight from the contract. */
export const isPart = ({ kind }: GraphMember) =>
  kind === "component" || kind === "reactHook";

/** Where app hooks find the RPC method behind a member of an app client. */
export const remoteKey = Symbol.for("bb.plugin.remote");
export interface Remote {
  readonly pluginId: string;
  readonly method: string;
  readonly contract: PluginRpcContract;
  pack(args: readonly unknown[]): unknown;
  unpack(packed: unknown): unknown[];
}

export function eventChannelName(serviceId: string, event: string): string {
  return wireMethod(serviceId, event);
}

/** The service named by a wire method, a cache tag or an event channel, if any. */
export function wireSubject(value: string): string | null {
  const start = value.startsWith("read:")
    ? 5
    : value.startsWith("stream:")
      ? 7
      : 0;
  const end = value.indexOf(":", start);
  return (
    parseWireMethod(end === -1 ? value.slice(start) : value.slice(start, end))
      ?.service ?? null
  );
}

type Validate = StandardSchemaV1["~standard"]["validate"];
function schema(
  validate: Validate,
  json?: StandardSchemaV1["~standard"]["jsonSchema"],
): StandardSchemaV1 {
  return Object.freeze({
    "~standard": {
      version: 1 as const,
      vendor: "bb",
      validate,
      ...(json === undefined ? {} : { jsonSchema: json }),
    },
  });
}

const nothingJson = () => ({ type: "null" });
/** No input or no output. The wire carries null. */
const nothing = schema(
  (value) =>
    value === undefined || value === null
      ? { value: null }
      : { issues: [{ message: "Expected no value" }] },
  { input: nothingJson, output: nothingJson },
);
const noOutput = schema(() => ({ value: null }), {
  input: nothingJson,
  output: nothingJson,
});

function within(
  key: string,
  issues: readonly StandardSchemaV1Issue[],
): StandardSchemaV1Issue[] {
  return issues.map((issue) => ({
    message: issue.message,
    path: [
      key,
      ...(issue.path === undefined
        ? []
        : Array.isArray(issue.path)
          ? issue.path
          : [issue.path]),
    ] as PropertyKey[],
  }));
}

function both(id: StandardSchemaV1, input: StandardSchemaV1): StandardSchemaV1 {
  const convert = (direction: "input" | "output") => {
    const a = id["~standard"].jsonSchema?.[direction];
    const b = input["~standard"].jsonSchema?.[direction];
    if (!a || !b) return undefined;
    return (options: { target: string }) => ({
      type: "object",
      properties: { id: a(options), input: b(options) },
      required: ["id"],
      additionalProperties: false,
    });
  };
  const jsonInput = convert("input");
  const jsonOutput = convert("output");
  return schema(
    async (value) => {
      if (value === null || typeof value !== "object" || Array.isArray(value))
        return { issues: [{ message: "Expected { id, input }" }] };
      const [first, second] = await Promise.all([
        id["~standard"].validate(Reflect.get(value, "id")),
        input["~standard"].validate(Reflect.get(value, "input")),
      ]);
      if (first.issues) return { issues: within("id", first.issues) };
      if (second.issues) return { issues: within("input", second.issues) };
      return { value: { id: first.value, input: second.value } };
    },
    jsonInput && jsonOutput
      ? { input: jsonInput, output: jsonOutput }
      : undefined,
  );
}

function optionalInput(input: StandardSchemaV1): StandardSchemaV1 {
  const json = input["~standard"].jsonSchema;
  return schema(async (value) => {
    const result = await input["~standard"].validate(value);
    // JSON has no undefined, so an omitted input arrives as null.
    if (!result.issues || value !== null) return result;
    const omitted = await input["~standard"].validate(undefined);
    return omitted.issues ? result : omitted;
  }, json);
}

export interface Envelope {
  readonly input: StandardSchemaV1;
  readonly output: StandardSchemaV1;
  /** How many of the caller's arguments the envelope carries. */
  readonly arity: number;
  pack(args: readonly unknown[]): unknown;
  unpack(value: unknown): unknown[];
}
const envelopes = new WeakMap<GraphMember, Envelope>();

export function envelope(member: GraphMember): Envelope {
  const known = envelopes.get(member);
  if (known) return known;
  const { id, input } = member;
  const made: Envelope = {
    output: member.output ?? noOutput,
    ...(id && input
      ? {
          arity: 2,
          input: both(id, input),
          pack: ([first, second]) => ({
            id: first,
            ...(second === undefined ? {} : { input: second }),
          }),
          unpack: (value) => {
            const pair = value as { id: unknown; input?: unknown };
            return [pair.id, pair.input];
          },
        }
      : id || input
        ? {
            arity: 1,
            input: id ?? optionalInput(input!),
            pack: ([only]) => (only === undefined ? null : only),
            unpack: (value) => [value],
          }
        : { arity: 0, input: nothing, pack: () => null, unpack: () => [] }),
  };
  envelopes.set(member, made);
  return made;
}

const placeFields = {
  thread: ["threadId", "threadIds"],
  project: ["projectId", "projectIds"],
  environment: ["environmentId", "environmentIds"],
  machine: ["hostId", "hostIds"],
} as const;

/** The IDs under one of the names, or undefined when none of them is there. */
function idsIn(value: unknown, names: readonly string[]): string[] | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const ids = names
    .map((name) => Reflect.get(value, name) as unknown)
    .filter((found) => found !== undefined && found !== null)
    .flat();
  return ids.length && ids.every((id) => typeof id === "string")
    ? (ids as string[])
    : undefined;
}

/** The places that a value names, for an `access` that asks for a role there. */
export function namedPlaces(access: PluginAccess, value: unknown): string[] {
  if (typeof access === "string") return [];
  const place = Object.keys(access)[0] as keyof typeof placeFields;
  return idsIn(value, placeFields[place]) ?? idsIn(value, ["keys"]) ?? [];
}

function accessOf(member: GraphMember): PluginRpcAccess | undefined {
  const { access, id, input } = member;
  if (access === undefined) return undefined;
  return {
    rule: access,
    places(packed) {
      const values = envelope(member).unpack(packed);
      const named = namedPlaces(access, input && values[id ? 1 : 0]);
      if (named.length || !id) return named;
      return typeof values[0] === "string" ? [values[0]] : [];
    },
  };
}

/** The RPC contract behind a service's methods and states. */
export function rpcContract(service: GraphService): PluginRpcContract {
  const contract: Record<string, PluginRpcContract[string]> = {};
  for (const [name, member] of Object.entries(service.members)) {
    if (member.kind !== "method" && member.kind !== "state") continue;
    const { input, output } = envelope(member);
    const access = accessOf(member);
    contract[wireMethod(service.id, name)] = {
      input,
      output,
      ...(access === undefined ? {} : { experimental_access: access }),
      ...(member.description === undefined
        ? {}
        : { experimental_description: member.description }),
      ...(member.retryable ? { experimental_retryable: true } : {}),
    };
  }
  return contract;
}

export function contextKey(id: string): string {
  return id.replace(/[-/]+(.)/g, (_, letter: string) => letter.toUpperCase());
}

/** The same method under its V1 name, where the id is a field of the input. */
export function aliased(
  alias: GraphAlias,
  member: GraphMember,
  endpoint: PluginRpcContract[string],
  publish?: (
    schema: StandardSchemaV1,
    direction: "input" | "output",
  ) => Record<string, unknown>,
): PluginRpcContract[string] {
  const { id, input } = member;
  const field = alias.id;
  if (id === undefined || field === undefined) return endpoint;
  const json = (
    published: NonNullable<typeof publish>,
    direction: "input" | "output",
  ) => {
    const { $schema, ...first } = published(id, direction);
    const rest: {
      properties?: object;
      required?: readonly string[];
      additionalProperties?: unknown;
    } = input ? published(input, direction) : {};
    return {
      ...($schema !== undefined && { $schema }),
      type: "object",
      properties: { [field]: first, ...rest.properties },
      required: [field, ...(rest.required ?? [])],
      ...(rest.additionalProperties !== undefined && {
        additionalProperties: rest.additionalProperties,
      }),
    };
  };
  const validateInput = async (value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return { issues: [{ message: `Expected { ${field} }` }] };
    const { [field]: first, ...others } = value as Record<string, unknown>;
    const checked = await id["~standard"].validate(first);
    if (checked.issues)
      return {
        issues: checked.issues.map(({ message }) => ({
          message,
          path: [field],
        })),
      };
    if (!input) return { value: checked.value };
    const second = await input["~standard"].validate(others);
    return second.issues
      ? second
      : { value: { id: checked.value, input: second.value } };
  };
  return {
    ...endpoint,
    input: {
      "~standard": {
        version: 1 as const,
        vendor: "bb",
        validate: validateInput,
        ...(publish && {
          jsonSchema: {
            input: () => json(publish, "input"),
            output: () => json(publish, "output"),
          },
        }),
      },
    },
  };
}

const bbOnlyServices: ReadonlySet<string> = new Set([
  "agent-skills",
  "database",
  "plugin-use",
  "sdk",
  "setup-guide",
  "sharing",
  "skill-registry",
  "terminal-shells",
  "thread-writes",
]);
/** Whether a service comes from `@get-bb/plugin/bb-only`, or has a slot from there. */
export function isBbOnly({ id, members }: GraphService): boolean {
  return (
    bbOnlyServices.has(id) ||
    Object.values(members).some(({ carriesData }) => carriesData === true)
  );
}
/** Stop a plugin from elsewhere that needs a part which can change in any release. */
export function refuseBbOnly(services: readonly GraphService[]): void {
  const service = services.find(isBbOnly);
  if (service)
    throw new Error(
      `"${service.id}" is only for plugins that ship with bb, because it can change in any release`,
    );
}

type ListenTo = (
  name: string,
  listener: unknown,
  options?: unknown,
) => () => void;
/** The same as `on`, for one event. */
export function onceOf(on: ListenTo): ListenTo {
  return (name, listener, options) => {
    if (typeof listener !== "function")
      throw new TypeError(`ctx.once("${name}") needs a function`);
    const stop = on(
      name,
      (...args: unknown[]) => {
        stop();
        return Reflect.apply(listener, undefined, args) as unknown;
      },
      options,
    );
    return stop;
  };
}
