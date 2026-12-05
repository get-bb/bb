import type { Static, TSchema } from "typebox";

export type OpKind = "read" | "write";
export type HookPower = "observe" | "rewrite" | "answer";

/**
 * Who may call an operation: any member, or the owner. Checked against the caller's role, which
 * the platform says with every call.
 */
export type Allow = "member" | "owner";

/**
 * Where an operation's implementation runs. `app` is the gateway, beside the app database;
 * `store` is a store's actor: the server's, or one person's own (`own`); `thread` is the thread's
 * actor, and such an operation's input names the thread in `threadId`. A call made anywhere else
 * is carried to the right place.
 */
export type OpScope = "app" | "store" | "thread";

/**
 * What a person must be in the thread an operation's input names. `read`: anyone who may read
 * it (every member for a shared thread, its creator alone for a private one). `write`: its
 * creator, the one person who changes it or makes it act. `look`: looking at what the thread
 * works on (its machine, its repository), which is its creator's alone too, and is refused in
 * words about looking. `manage`: deleting it, which is its creator's, or the server owner's for
 * a shared thread. An operation that says nothing needs what its kind is, so a write to a
 * thread is its creator's unless it says it is about the caller's own row.
 */
export type ThreadNeed = "read" | "write" | "look" | "manage";

export const threadNeed = (op: Pick<Op, "kind" | "thread">): ThreadNeed =>
  op.thread ?? (op.kind === "write" ? "write" : "read");

/** What a door's `enabledFor` and an implementation's `offered` are told about the thread. */
export interface DoorContext {
  threadId: string;
}

export interface AgentDoor {
  /** The tool's name as the model sees it. */
  name: string;
  description: string;
  enabledFor?(context: DoorContext): boolean;
}

export type CliContextField = "cwd" | "threadId";

export interface CliDoor<Input = unknown, Output = unknown> {
  /** The words after the program's name, for example `thread list`. */
  path: string;
  summary: string;
  description?: string;
  /** Input fields taken by position, in order. The rest are flags. */
  positionals?: readonly (keyof Input & string)[];
  /** Input fields filled from where the command is run. */
  from?: { readonly [Field in keyof Input & string]?: CliContextField };
  print?(output: Output, input: Input): string;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface HttpDoor {
  method: HttpMethod;
  /** Under `/api/v1`. Its first segment is the contract's name; `:name` segments are input fields. */
  path: string;
  status?: 200 | 201 | 202;
  /** Answer `null` with 204 and no body. */
  empty?: 204;
}

export interface Doors<Input = unknown, Output = unknown> {
  agent?: AgentDoor;
  cli?: CliDoor<Input, Output>;
  http?: HttpDoor;
}

export interface Op<
  Input extends TSchema = TSchema,
  Output extends TSchema = TSchema,
> {
  readonly type: "op";
  readonly name: string;
  readonly input: Input;
  readonly output: Output;
  readonly kind: OpKind;
  readonly scope: OpScope;
  readonly hooks: HookPower;
  readonly allow: Allow;
  /**
   * For an operation in a store: whether this input asks for a person's own store rather than
   * the server's. The caller's own, asked from a page; the starter's, asked from a thread. An
   * internal operation may name the person instead, by their id, for work the plugin does for
   * someone who is not the caller. Absent: always the server's.
   */
  readonly own?: (input: never) => boolean | string;
  /** What the caller must be in the thread it names, where that is not what its kind says. */
  readonly thread?: ThreadNeed;
  /**
   * Refuse a caller that is not a person in a conversation: a schedule, a sub-agent, or a
   * plugin's own background work. For what costs money or widens what the agent can reach.
   */
  readonly person: boolean;
  /** Input fields kept out of the audit log. */
  readonly secret: readonly string[];
  /** Not callable from outside the server. */
  readonly internal: boolean;
  readonly audit: boolean;
  readonly doors: Doors;
  readonly description?: string;
}

export interface EventDef<Payload extends TSchema = TSchema> {
  readonly type: "event";
  readonly name: string;
  readonly payload: Payload;
  readonly description?: string;
}

export type EventPayload<Event extends EventDef> = Static<Event["payload"]>;

export type SlotCheck<Item> = (
  item: Item,
  mine: readonly Item[],
) => string | null;

export interface Slot<Item = unknown> {
  readonly type: "slot";
  readonly name: string;
  readonly key: string | null;
  readonly pick: "one" | "many";
  readonly check: SlotCheck<Item> | null;
  readonly item?: Item;
  readonly description?: string;
}

export interface Live<Value extends TSchema = TSchema> {
  readonly type: "live";
  readonly name: string;
  readonly value: Value;
  readonly description?: string;
}

/** A slot with its item type erased, as a contract holds it. */
export interface SlotShape {
  readonly type: "slot";
  readonly name: string;
  readonly key: string | null;
  readonly pick: "one" | "many";
  readonly check: SlotCheck<never> | null;
  readonly description?: string;
}

export interface Described {
  description?: string;
}

function told({ description }: Described): Described {
  return description === undefined ? {} : { description };
}

export type ContractMember = Op | EventDef | SlotShape | Live;

export interface OpOptions<Input extends TSchema, Output extends TSchema> {
  input: Input;
  output: Output;
  kind?: OpKind;
  scope?: OpScope;
  hooks?: HookPower;
  allow?: Allow;
  own?: (input: Static<Input>) => boolean | string;
  thread?: ThreadNeed;
  person?: boolean;
  secret?: readonly string[];
  internal?: boolean;
  audit?: boolean;
  description?: string;
  doors?: Doors<Static<Input>, Static<Output>>;
}

export function op<Input extends TSchema, Output extends TSchema>(
  options: OpOptions<Input, Output>,
): Op<Input, Output> {
  const { input, output } = options;
  const {
    kind = "read",
    scope = "store",
    hooks = "rewrite",
    allow = "member",
  } = options;
  const {
    person = false,
    secret = [],
    internal = false,
    audit = true,
  } = options;
  const doors = (options.doors ?? {}) as Doors;
  return {
    type: "op",
    name: "",
    input,
    output,
    kind,
    scope,
    hooks,
    allow,
    ...(options.own === undefined
      ? {}
      : { own: options.own as (input: never) => boolean | string }),
    ...(options.thread === undefined ? {} : { thread: options.thread }),
    person,
    secret,
    internal,
    audit,
    doors,
    ...told(options),
  };
}

export function event<Payload extends TSchema>(
  payload: Payload,
  about: Described = {},
): EventDef<Payload> {
  return { type: "event", name: "", payload, ...told(about) };
}

export function slot<Item>(
  options: {
    key?: keyof Item & string;
    pick?: "one" | "many";
    check?: SlotCheck<Item>;
    description?: string;
  } = {},
): Slot<Item> {
  const { key = null, pick = "many", check = null } = options;
  return { type: "slot", name: "", key, pick, check, ...told(options) };
}

/** A pick-one slot that holds an object: the one thing that provides an interface. */
export function service<Interface>(about: Described = {}): Slot<Interface> {
  return {
    type: "slot",
    name: "",
    key: null,
    pick: "one",
    check: null,
    ...told(about),
  };
}

/** A value the server holds and pushes to the apps that show it. */
export function live<Value extends TSchema>(
  value: Value,
  about: Described = {},
): Live<Value> {
  return { type: "live", name: "", value, ...told(about) };
}

type Members = Readonly<Record<string, ContractMember>>;
const homes = new WeakMap<object, Members>();

/**
 * Name what a feature offers. Each member is given the name `<id>.<key>`, which is how the
 * kernel, the audit log and the REST API know it.
 */
export function contract<const Members extends Record<string, ContractMember>>(
  id: string,
  members: Members,
): Members {
  const named = Object.entries(members).map(([key, member]) => [
    key,
    Object.freeze({ ...member, name: `${id}.${key}` }),
  ]);
  const whole = Object.freeze(Object.fromEntries(named)) as Members;
  for (const member of Object.values(whole)) homes.set(member, whole);
  return whole;
}

/** The contract a member was declared in. */
export function contractOf(member: object): Members | null {
  return homes.get(member) ?? null;
}
