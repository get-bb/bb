import type { Static } from "typebox";
import {
  type Allow,
  type ContractMember,
  contractOf,
  type DoorContext,
  type EventDef,
  type HookPower,
  type Live,
  type Op,
  type OpKind,
  type OpScope,
  type Slot,
} from "./contract.ts";
import { accept } from "./schema.ts";

/** How a call arrived: the app, the CLI, an agent's tool call, plain HTTP, a webhook, or the host itself. */
export type Door = "app" | "cli" | "agent" | "http" | "webhook" | "system";
export type CallerRole = "owner" | "member" | "system";
/** Built-in guards run outermost, then the product's own. */
export type Tier = "policy" | "product";
export type HookAction =
  | "rewrote-input"
  | "rewrote-output"
  | "answered"
  | "denied"
  | "failed";
export type OpOutcome = "ok" | "denied" | "error";
export type OpErrorCode =
  | "denied"
  | "forbidden"
  | "unimplemented"
  | "invalid_input"
  | "invalid_output"
  | "not_found"
  | "conflict"
  | "unavailable";
export type FailureCode = "not_found" | "conflict" | "unavailable" | "invalid";

/** Who a call is from. Set by the gateway from the session and the app database, never by a client. */
export interface Caller {
  /**
   * The person acting: for a call from a thread (its agent, its plugins' own work), the thread's
   * creator, as whom it acts. Null for work nobody asked for.
   */
  user: string | null;
  role: CallerRole;
  door: Door;
  thread: string | null;
  /**
   * Whether a person is acting in a conversation. False for a schedule, a sub-agent and a
   * plugin's background work, which are refused what only a person may start.
   */
  person: boolean;
  /** The plugins the call passed through, outermost first. */
  via: readonly string[];
  /**
   * The API token the request was made with, when it was not a session. The gateway has already
   * held the call to the token's scope; this is here so that an operation can
   * refuse what no token may do, and it is also named in `via` as `token:<id>`.
   */
  token?: { id: string; scope: "read" | "write" };
}

export const SYSTEM_CALLER: Caller = {
  user: null,
  role: "system",
  door: "system",
  thread: null,
  person: false,
  via: [],
};

export interface HookTrace {
  plugin: string;
  action: HookAction;
}

/** One line of the audit log: who did what, through which door and which plugins. */
export interface AuditRecord {
  at: number;
  op: string;
  kind: OpKind;
  caller: Caller;
  hooks: HookTrace[];
  outcome: OpOutcome;
  detail: string | null;
  durationMs: number;
  input: string | null;
}

export class OpError extends Error {
  constructor(
    readonly code: OpErrorCode,
    message: string,
    readonly plugin: string | null = null,
    cause?: unknown,
    readonly reason: string | null = null,
    readonly hint: string | null = null,
  ) {
    super(message, { cause });
    this.name = "OpError";
  }
}

/**
 * What `deny` and `fail` throw. It is an `OpError` with no plugin yet: the kernel adds the
 * plugin whose code refused, and outside the kernel it is answered as it stands.
 */
class Refusal extends OpError {
  constructor(
    code: OpErrorCode,
    message: string,
    reason: string | null = null,
    hint: string | null = null,
  ) {
    super(code, message, null, undefined, reason, hint);
  }
}

function attributed(error: Refusal, plugin: string): OpError {
  const { code, message, reason, hint } = error;
  return new OpError(code, message, plugin, undefined, reason, hint);
}

/** Thrown by `toolError`: fails an agent tool call with its text and nothing else. */
export class ToolFailure extends Error {}

export function toolError(text: string): never {
  throw new ToolFailure(text);
}

/** Refuse a call from a hook or an implementation: 403, `denied`. */
export function deny(reason: string): never {
  throw new Refusal("denied", reason);
}

/** Fail a call with a code callers can test and a message for people. */
export function fail(
  code: FailureCode,
  message: string,
  options: { reason?: string; hint?: string } = {},
): never {
  const known = code === "invalid" ? "invalid_input" : code;
  const { reason = null, hint = null } = options;
  throw new Refusal(known, message, reason, hint);
}

type MaybePromise<T> = T | Promise<T>;
export type In<O extends Op> = Static<O["input"]>;
export type Out<O extends Op> = Static<O["output"]>;
type ValueOf<L extends Live> = Static<L["value"]>;

export interface Next<Input, Output> {
  (input?: Input): Promise<Output>;
  readonly origin: Caller;
}
export type Hook<Input, Output> = (
  input: Input,
  next: Next<Input, Output>,
) => MaybePromise<Output>;
export interface CallContext {
  caller: Caller;
  signal: AbortSignal;
}
export type Implementation<Input, Output> = (
  input: Input,
  context: CallContext,
) => MaybePromise<Output>;
export type Listener<Payload> = (payload: Payload) => unknown;
export interface Registration {
  /** A crash or an overrun in this hook refuses the call instead of letting it through. */
  failClosed(): Registration;
}
export interface CallOptions {
  signal?: AbortSignal;
}
export interface SlotEntryView<Item> {
  plugin: string;
  item: Item;
}
/**
 * Who is told: everyone by default. `userId`: that person alone. `threadId`: only those who may
 * read that thread (nobody, once it is gone). `owners`: the server's owners as well, for what is
 * about one person and also the owner's to see.
 */
export interface Audience {
  userId?: string;
  threadId?: string;
  owners?: boolean;
}

export interface LiveHandle<Value> {
  get(audience?: Audience): Value;
  set(value: Value, audience?: Audience): void;
  update(change: (value: Value) => Value, audience?: Audience): void;
}

export interface OpCalls {
  call<O extends Op>(
    op: O,
    input: In<O>,
    options?: CallOptions,
  ): Promise<Out<O>>;
  emit<E extends EventDef>(
    event: E,
    payload: Static<E["payload"]>,
    audience?: Audience,
  ): void;
  read<Item>(slot: Slot<Item>): Item[];
  entries<Item>(slot: Slot<Item>): SlotEntryView<Item>[];
  find<Item>(slot: Slot<Item>, key: string): Item | null;
  pick<Item>(slot: Slot<Item>): Item | null;
  use<Item>(slot: Slot<Item>): Item;
  value<L extends Live>(live: L): ValueOf<L> | undefined;
  /** Tell the apps that what an operation returns, or a live value, has changed. */
  changed(member: Op | Live, audience?: Audience): void;
}

export interface ImplementOptions {
  /** Returning false hides the operation's agent door from that thread. */
  offered?(context: DoorContext): boolean;
}

export interface PluginVerbs extends OpCalls {
  implement<O extends Op>(
    op: O,
    run: Implementation<In<O>, Out<O>>,
    options?: ImplementOptions,
  ): void;
  on<O extends Op>(op: O, hook: Hook<In<O>, Out<O>>): Registration;
  on<O extends Op>(
    op: O,
    matcher: Partial<In<O>>,
    hook: Hook<In<O>, Out<O>>,
  ): Registration;
  on<E extends EventDef>(
    event: E,
    listener: Listener<Static<E["payload"]>>,
  ): Registration;
  add<Item>(slot: Slot<Item>, item: Item): () => void;
  wrap<Item>(
    slot: Slot<Item>,
    matcher: Partial<Item> | null,
    change: (item: Item) => Item,
  ): void;
  provide<L extends Live>(live: L, initial: ValueOf<L>): LiveHandle<ValueOf<L>>;
}

export interface PluginScope extends PluginVerbs {
  dispose(): void;
}

export interface KernelInspection {
  ops: {
    name: string;
    kind: OpKind;
    scope: OpScope;
    hooks: HookPower;
    allow: Allow;
    owner: string | null;
    doors: string[];
    chain: { plugin: string; tier: Tier; failClosed: boolean }[];
  }[];
  events: { name: string; listeners: string[] }[];
  slots: { name: string; pick: "one" | "many"; entries: string[] }[];
  live: { name: string; owner: string }[];
  plugins: { id: string; tier: Tier }[];
  contracts: { id: string; plugin: string; members: string[] }[];
}

export interface KnownContract {
  id: string;
  plugin: string;
  members: Readonly<Record<string, ContractMember>>;
}

export interface Kernel extends OpCalls {
  scope(plugin: string, tier: Tier): PluginScope;
  /**
   * Make a contract known here though nothing here implements it, so that its operations can be
   * found by name and carried to where they run.
   */
  declare(
    plugin: string,
    members: Readonly<Record<string, ContractMember>>,
  ): void;
  op(name: string): Op | null;
  ops(): {
    op: Op;
    owner: string | null;
    offered: ((context: DoorContext) => boolean) | null;
  }[];
  contracts(): KnownContract[];
  live(name: string): Live | null;
  /** Called whenever a slot changes. */
  watch(listener: () => void): () => void;
  version(): number;
  /**
   * Hand an event that happened somewhere else to this kernel's listeners. Resolves once every
   * listener has finished, so that whoever brought the event can wait for what it set off.
   */
  deliver(name: string, payload: unknown): Promise<void>;
  inspect(): KernelInspection;
}

export interface KernelOptions {
  currentCaller(): Caller;
  /** Run `work` with `caller` as the current caller, across awaits. */
  enter<T>(caller: Caller, work: () => T): T;
  record(entry: AuditRecord): void;
  now(): number;
  warn(message: string, fields: Record<string, unknown>): void;
  /**
   * Whether this kernel is where the operation runs for this input. Elsewhere the call is handed
   * to `forward` untouched, and the kernel at home validates it, runs its hooks and records it.
   */
  home?(op: Op, input: unknown): boolean;
  forward?(op: Op, input: unknown, context: CallContext): Promise<unknown>;
  changed?(name: string, audience: Audience): void;
  emitted?(event: EventDef, payload: unknown, audience: Audience): void;
  /**
   * Told of work a listener started and nobody is waiting for, so that the place can stay
   * loaded until it is done.
   */
  pending?(work: Promise<unknown>): void;
  hookBudgetMs?: number;
}

type AnyHook = Hook<unknown, unknown>;
type Matcher = Record<string, unknown>;

interface HookEntry {
  plugin: string;
  tier: Tier;
  order: number;
  matcher: Matcher | null;
  run: AnyHook;
  failClosed: boolean;
}

interface OpState {
  op: Op;
  owner: {
    plugin: string;
    run: Implementation<unknown, unknown>;
    offered: ((context: DoorContext) => boolean) | null;
  } | null;
  chain: HookEntry[];
}

interface ListenerEntry {
  plugin: string;
  run: Listener<unknown>;
}

interface AnySlot {
  readonly name: string;
  readonly key: string | null;
  readonly pick: "one" | "many";
}

interface SlotEntry {
  plugin: string;
  tier: Tier;
  order: number;
  item: unknown;
}

interface WrapEntry {
  plugin: string;
  tier: Tier;
  order: number;
  matcher: Matcher | null;
  change: (item: unknown) => unknown;
}

interface SlotState {
  slot: AnySlot;
  entries: SlotEntry[];
  wraps: WrapEntry[];
  shown: { views: SlotEntryView<unknown>[]; items: unknown[] } | null;
}

interface LiveState {
  live: Live;
  owner: string;
  value: unknown;
  users: Map<string, unknown>;
}

const TIER_RANK: Record<Tier, number> = { policy: 0, product: 1 };
const ROLE_RANK: Record<CallerRole, number> = {
  member: 0,
  owner: 1,
  system: 2,
};
const INPUT_RECORD_LIMIT = 600;
const DEFAULT_HOOK_BUDGET_MS = 10_000;
const UNSETTLED = Symbol("unsettled");

function refusal(op: Op, { role, person }: Caller): string | null {
  if (role === "system") return null;
  if (ROLE_RANK[role] < ROLE_RANK[op.allow]) {
    return `Only the owner may call ${op.name}`;
  }
  if (op.person && !person) {
    return `${op.name} can only be started by a person in a conversation`;
  }
  return null;
}

function matches(matcher: Matcher | null, input: unknown): boolean {
  if (matcher === null) return true;
  if (typeof input !== "object" || input === null) return false;
  const fields = input as Record<string, unknown>;
  return Object.entries(matcher).every(([key, value]) => fields[key] === value);
}

/** An operation's input as the audit log keeps it: secrets removed, and cut to a sensible length. */
export function describeInput(op: Op, input: unknown): string | null {
  if (input === undefined) return null;
  const redact = (key: string, value: unknown) =>
    op.secret.includes(key) ? "[secret]" : value;
  try {
    const text = JSON.stringify(input, redact) ?? null;
    if (text === null || text.length <= INPUT_RECORD_LIMIT) return text;
    return `${text.slice(0, INPUT_RECORD_LIMIT)}…`;
  } catch {
    return null;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function byTier<Entry extends { tier: Tier; order: number }>(
  entries: Entry[],
  outermost: Tier,
): Entry[] {
  const direction = outermost === "policy" ? 1 : -1;
  return [...entries].sort(
    (a, b) =>
      direction * (TIER_RANK[a.tier] - TIER_RANK[b.tier]) || a.order - b.order,
  );
}

/** A hook's time budget, which stops while the rest of the chain runs beneath it. */
function stopwatch(budgetMs: number) {
  let spent = 0;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expire = () => {};
  const expired = new Promise<never>((_resolve, reject) => {
    expire = () => reject(new Error(`ran past its ${budgetMs} ms budget`));
  });
  expired.catch(() => {});
  let stopped = false;
  const resume = () => {
    if (stopped) return;
    startedAt = Date.now();
    timer = setTimeout(expire, Math.max(budgetMs - spent, 0));
  };
  const pause = () => {
    clearTimeout(timer);
    spent += Date.now() - startedAt;
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  resume();
  return { expired, pause, resume, stop };
}

/**
 * The kernel: every operation, event, slot and live value the plugins of one place declared,
 * and the one path a call takes through them. Core features use it exactly as any plugin does.
 */
export function createKernel(options: KernelOptions): Kernel {
  const ops = new Map<string, OpState>();
  const listeners = new Map<string, ListenerEntry[]>();
  const heard = new Map<string, EventDef>();
  const slots = new Map<string, SlotState>();
  const lives = new Map<string, LiveState>();
  const watchers = new Set<() => void>();
  const scopes = new Map<string, { tier: Tier; count: number }>();
  const budgetMs = options.hookBudgetMs ?? DEFAULT_HOOK_BUDGET_MS;
  // Made for each call that brings none. One kept here would belong to whichever request made
  // the kernel, and a runtime that ties I/O to its request refuses it in any other.
  const neverAborted = () => new AbortController().signal;
  let order = 0;
  let version = 0;

  const contracts = new Map<string, KnownContract>();
  const learn = (
    plugin: string,
    member: ContractMember,
    undo: (() => void)[],
  ): void => {
    const members = contractOf(member);
    const [id = ""] = member.name.split(".");
    if (members === null || contracts.has(id)) return;
    const known = { id, plugin, members };
    contracts.set(id, known);
    for (const definition of Object.values(members)) {
      const state = slots.get(definition.name);
      if (definition.type !== "slot" || state === undefined) continue;
      if (state.slot === definition) continue;
      state.slot = definition;
      touched(state);
    }
    undo.push(() => {
      if (contracts.get(id) === known) contracts.delete(id);
    });
  };

  const stateOf = (op: Op): OpState => {
    const known = ops.get(op.name);
    if (known !== undefined) return known;
    const created: OpState = { op, owner: null, chain: [] };
    ops.set(op.name, created);
    return created;
  };

  const slotOf = (slot: AnySlot): SlotState => {
    const known = slots.get(slot.name);
    if (known !== undefined) return known;
    const created: SlotState = { slot, entries: [], wraps: [], shown: null };
    slots.set(slot.name, created);
    return created;
  };

  const touched = (state: SlotState) => {
    state.shown = null;
    version += 1;
    for (const watcher of [...watchers]) watcher();
  };

  const shownOf = (slot: AnySlot) => {
    const state = slotOf(slot);
    if (state.shown !== null) return state.shown;
    const { key, pick } = state.slot;
    const ranked = byTier(state.entries, "product");
    let winners = pick === "one" ? ranked.slice(-1) : state.entries;
    if (pick === "many" && key !== null) {
      const byKey = new Map<unknown, SlotEntry>();
      for (const entry of ranked)
        byKey.set((entry.item as Record<string, unknown>)[key], entry);
      winners = [...byKey.values()];
    }
    const wraps = byTier(state.wraps, "product");
    const views = winners.map(({ plugin, item }) => {
      let shown = item;
      for (const wrap of wraps) {
        if (!matches(wrap.matcher, shown)) continue;
        try {
          shown = wrap.change(shown);
        } catch (error) {
          options.warn("A slot wrapper failed", {
            plugin: wrap.plugin,
            slot: slot.name,
            reason: messageOf(error),
          });
        }
      }
      return { plugin, item: shown };
    });
    state.shown = { views, items: views.map(({ item }) => item) };
    return state.shown;
  };

  /** Tell an event's listeners. Resolves with the work they started, or null for a bad payload. */
  const announce = (
    event: EventDef,
    payload: unknown,
  ): Promise<void> | null => {
    const parsed = accept(event.payload, payload, true);
    if (!parsed.ok) {
      options.warn("An event payload is invalid", {
        event: event.name,
        reason: parsed.message,
      });
      return null;
    }
    const started: Promise<unknown>[] = [];
    for (const { plugin, run: listen } of listeners.get(event.name) ?? []) {
      const failed = (error: unknown) => {
        options.warn("A plugin listener failed", {
          plugin,
          event: event.name,
          reason: messageOf(error),
        });
      };
      try {
        started.push(Promise.resolve(listen(parsed.value)).catch(failed));
      } catch (error) {
        failed(error);
      }
    }
    const all = Promise.all(started).then(() => undefined);
    if (started.length > 0) options.pending?.(all);
    return all;
  };

  async function run(
    op: Op,
    raw: unknown,
    caller: Caller,
    signal: AbortSignal,
  ): Promise<unknown> {
    // Somewhere else is where this runs. It is checked, hooked and recorded there, once.
    if (options.home !== undefined && !options.home(op, raw)) {
      if (options.forward === undefined) {
        throw new OpError(
          "unimplemented",
          `${op.name} cannot be reached from here`,
        );
      }
      return options.forward(op, raw, { caller, signal });
    }
    const refused = refusal(op, caller);
    if (refused !== null) throw new OpError("forbidden", refused);
    const accepted = accept(op.input, raw);
    if (!accepted.ok)
      throw new OpError("invalid_input", `${op.name}: ${accepted.message}`);
    const state = stateOf(op);
    const chain = byTier(state.chain, "policy");
    const traces: HookTrace[] = [];
    const owner = async (input: unknown): Promise<unknown> => {
      if (state.owner === null)
        throw new OpError("unimplemented", `Nothing implements ${op.name}`);
      const { plugin, run: answer } = state.owner;
      try {
        return await answer(input, { caller, signal });
      } catch (error) {
        throw error instanceof Refusal ? attributed(error, plugin) : error;
      }
    };
    const dispatch = async (
      index: number,
      input: unknown,
    ): Promise<unknown> => {
      const entry = chain[index];
      if (entry === undefined) return owner(input);
      if (!matches(entry.matcher, input)) return dispatch(index + 1, input);
      const { plugin } = entry;
      const flight: { beneath: Promise<unknown> | null } = { beneath: null };
      const watch = stopwatch(budgetMs);
      const forward = (replacement: unknown = input) => {
        if (flight.beneath !== null) return flight.beneath;
        const passed = op.hooks === "observe" ? input : replacement;
        if (passed !== input) traces.push({ plugin, action: "rewrote-input" });
        watch.pause();
        const beneath = dispatch(index + 1, passed);
        beneath.then(watch.resume, watch.resume);
        flight.beneath = beneath;
        return beneath;
      };
      const next = Object.assign(forward, { origin: caller });
      try {
        const hooked = Promise.resolve(entry.run(input, next));
        const answer = await Promise.race([hooked, watch.expired]);
        if (flight.beneath === null) {
          if (op.hooks !== "answer")
            throw new Error(`a hook on ${op.name} must call next`);
          traces.push({ plugin, action: "answered" });
          return answer;
        }
        const result = await flight.beneath;
        if (op.hooks === "observe") return result;
        if (answer !== result)
          traces.push({ plugin, action: "rewrote-output" });
        return answer;
      } catch (error) {
        const pending = flight.beneath;
        const failure =
          pending === null
            ? UNSETTLED
            : await pending.then(
                () => UNSETTLED,
                (reason: unknown) => reason,
              );
        // The rest of the chain failed, and the hook only passed that on.
        if (failure !== UNSETTLED && failure === error) throw error;
        if (error instanceof Refusal && op.hooks === "answer") {
          traces.push({ plugin, action: "denied" });
          throw attributed(error, plugin);
        }
        const reason = messageOf(error);
        options.warn("A plugin hook failed", { plugin, op: op.name, reason });
        if (entry.failClosed) {
          traces.push({ plugin, action: "denied" });
          throw new OpError(
            "denied",
            `${plugin} could not check ${op.name}: ${reason}`,
            plugin,
          );
        }
        traces.push({ plugin, action: "failed" });
        return pending ?? dispatch(index + 1, input);
      } finally {
        watch.stop();
      }
    };
    const startedAt = options.now();
    const finish = (outcome: OpOutcome, detail: string | null) => {
      const decided = traces.some(
        ({ action }) => action === "answered" || action === "denied",
      );
      if (!op.audit) return;
      // A read that went through untouched is not worth a line.
      if (op.kind === "read" && outcome === "ok" && !decided) return;
      options.record({
        at: startedAt,
        op: op.name,
        kind: op.kind,
        caller,
        hooks: traces,
        outcome,
        detail,
        durationMs: options.now() - startedAt,
        input: describeInput(op, accepted.value),
      });
    };
    let result: unknown;
    try {
      result = await dispatch(0, accepted.value);
    } catch (error) {
      const denied = error instanceof OpError && error.code === "denied";
      finish(denied ? "denied" : "error", messageOf(error));
      throw error;
    }
    const produced = accept(op.output, result, true);
    if (!produced.ok) {
      const problem = `${op.name}: ${produced.message}`;
      finish("error", problem);
      throw new OpError("invalid_output", problem);
    }
    finish("ok", null);
    return produced.value;
  }

  const calls = (caller: () => Caller): OpCalls => ({
    call<O extends Op>(
      op: O,
      input: In<O>,
      { signal = neverAborted() }: CallOptions = {},
    ) {
      return run(op, input, caller(), signal) as Promise<Out<O>>;
    },
    emit(event, payload, audience = {}) {
      if (announce(event, payload) !== null)
        options.emitted?.(event, payload, audience);
    },
    read<Item>(slot: Slot<Item>): Item[] {
      return shownOf(slot).items as Item[];
    },
    entries<Item>(slot: Slot<Item>): SlotEntryView<Item>[] {
      return shownOf(slot).views as SlotEntryView<Item>[];
    },
    find<Item>(slot: Slot<Item>, wanted: string): Item | null {
      const { key } = slot;
      if (key === null) throw new Error(`${slot.name} is not a keyed slot`);
      const found = shownOf(slot).items.find(
        (item) => (item as Record<string, unknown>)[key] === wanted,
      );
      return found === undefined ? null : (found as Item);
    },
    pick<Item>(slot: Slot<Item>): Item | null {
      const last = shownOf(slot).items.at(-1);
      return last === undefined ? null : (last as Item);
    },
    use<Item>(slot: Slot<Item>): Item {
      const { items } = shownOf(slot);
      if (items.length === 0) throw new Error(`Nothing provides ${slot.name}`);
      return items.at(-1) as Item;
    },
    value<L extends Live>(live: L): ValueOf<L> | undefined {
      const state = lives.get(live.name);
      const user = caller().user;
      if (state === undefined) return undefined;
      const value =
        user !== null && state.users.has(user)
          ? state.users.get(user)
          : state.value;
      return value as ValueOf<L>;
    },
    changed(member, audience = {}) {
      options.changed?.(member.name, audience);
    },
  });

  const direct = calls(options.currentCaller);

  function scope(plugin: string, tier: Tier): PluginScope {
    const undo: (() => void)[] = [];
    let live = true;
    const known = scopes.get(plugin) ?? { tier, count: 0 };
    known.count += 1;
    scopes.set(plugin, known);
    const alive = () => {
      if (!live) throw new Error(`Plugin "${plugin}" was unloaded`);
    };
    const drop =
      <T>(list: T[], entry: T, after: () => void = () => {}) =>
      () => {
        const index = list.indexOf(entry);
        if (index >= 0) list.splice(index, 1);
        after();
      };
    const through = (): Caller => {
      const caller = options.currentCaller();
      if (caller.via.at(-1) === plugin) return caller;
      return { ...caller, via: [...caller.via, plugin] };
    };
    const own = calls(through);
    return {
      ...direct,
      call<O extends Op>(
        op: O,
        input: In<O>,
        { signal = neverAborted() }: CallOptions = {},
      ) {
        alive();
        // A plugin calling its own operation is not a second plugin in the chain.
        const mine = ops.get(op.name)?.owner?.plugin === plugin;
        const caller = mine ? options.currentCaller() : through();
        return options.enter(
          caller,
          () => run(op, input, caller, signal) as Promise<Out<O>>,
        );
      },
      emit(event, payload, audience) {
        alive();
        learn(plugin, event, undo);
        own.emit(event, payload, audience);
      },
      implement(op, implementation, { offered = null } = {}) {
        alive();
        learn(plugin, op, undo);
        const state = stateOf(op);
        if (state.owner !== null) {
          throw new Error(
            `${op.name} is already implemented by ${state.owner.plugin}`,
          );
        }
        const owner = {
          plugin,
          run: implementation as Implementation<unknown, unknown>,
          offered,
        };
        state.op = op;
        state.owner = owner;
        undo.push(() => {
          if (state.owner === owner) state.owner = null;
        });
      },
      on(target: Op | EventDef, second: unknown, third?: unknown) {
        alive();
        if (target.type === "event") {
          heard.set(target.name, target);
          const entry = { plugin, run: second as Listener<unknown> };
          const list = listeners.get(target.name) ?? [];
          listeners.set(target.name, list);
          list.push(entry);
          undo.push(drop(list, entry));
          const registration: Registration = { failClosed: () => registration };
          return registration;
        }
        learn(plugin, target, undo);
        const state = stateOf(target);
        const hook = (third ?? second) as AnyHook;
        const matcher = third === undefined ? null : (second as Matcher);
        order += 1;
        const entry: HookEntry = {
          plugin,
          tier,
          order,
          matcher,
          run: hook,
          failClosed: false,
        };
        state.chain.push(entry);
        undo.push(drop(state.chain, entry));
        const registration: Registration = {
          failClosed() {
            if (target.hooks !== "answer") {
              throw new Error(`${target.name} cannot be refused by a hook`);
            }
            entry.failClosed = true;
            return registration;
          },
        };
        return registration;
      },
      add(slot, item) {
        alive();
        learn(plugin, slot as ContractMember, undo);
        const state = slotOf(slot);
        if (slot.check !== null) {
          const mine = state.entries
            .filter((entry) => entry.plugin === plugin)
            .map((entry) => entry.item as typeof item);
          const problem = slot.check(item, mine);
          if (problem !== null) throw new Error(`${slot.name}: ${problem}`);
        }
        order += 1;
        const entry: SlotEntry = { plugin, tier, order, item };
        state.entries.push(entry);
        const remove = drop(state.entries, entry, () => touched(state));
        undo.push(remove);
        touched(state);
        return remove;
      },
      wrap(slot, matcher, change) {
        alive();
        const state = slotOf(slot);
        order += 1;
        const entry: WrapEntry = {
          plugin,
          tier,
          order,
          matcher: matcher as Matcher | null,
          change: change as (item: unknown) => unknown,
        };
        state.wraps.push(entry);
        undo.push(drop(state.wraps, entry, () => touched(state)));
        touched(state);
      },
      provide<L extends Live>(definition: L, initial: ValueOf<L>) {
        alive();
        learn(plugin, definition, undo);
        const held = lives.get(definition.name);
        if (held !== undefined) {
          throw new Error(
            `${definition.name} is already provided by ${held.owner}`,
          );
        }
        const parse = (value: unknown) => {
          const parsed = accept(definition.value, value);
          if (!parsed.ok)
            throw new Error(`${definition.name}: ${parsed.message}`);
          return parsed.value;
        };
        const state: LiveState = {
          live: definition,
          owner: plugin,
          value: parse(initial),
          users: new Map(),
        };
        lives.set(definition.name, state);
        undo.push(() => {
          if (lives.get(definition.name) === state)
            lives.delete(definition.name);
        });
        const get = ({ userId }: Audience = {}) =>
          (userId !== undefined && state.users.has(userId)
            ? state.users.get(userId)
            : state.value) as ValueOf<L>;
        const set = (value: ValueOf<L>, { userId }: Audience = {}) => {
          alive();
          const parsed = parse(value);
          if (userId === undefined) state.value = parsed;
          else state.users.set(userId, parsed);
          options.changed?.(
            definition.name,
            userId === undefined ? {} : { userId },
          );
        };
        return {
          get,
          set,
          update: (change, audience) => set(change(get(audience)), audience),
        };
      },
      dispose() {
        if (!live) return;
        known.count -= 1;
        if (known.count === 0) scopes.delete(plugin);
        live = false;
        for (const revert of undo.reverse()) revert();
        undo.length = 0;
      },
    };
  }

  return {
    ...direct,
    scope,
    declare(plugin, members) {
      const [first] = Object.values(members);
      if (first !== undefined) learn(plugin, first, []);
    },
    op: (name) =>
      ops.get(name)?.op ??
      [...contracts.values()]
        .flatMap(({ members }) => Object.values(members))
        .find(
          (member): member is Op =>
            member.type === "op" && member.name === name,
        ) ??
      null,
    ops: () =>
      [...ops.values()].map(({ op, owner }) => ({
        op,
        owner: owner?.plugin ?? null,
        offered: owner?.offered ?? null,
      })),
    contracts: () => [...contracts.values()],
    live: (name) => lives.get(name)?.live ?? null,
    watch(listener) {
      watchers.add(listener);
      return () => void watchers.delete(listener);
    },
    version: () => version,
    async deliver(name, payload) {
      const event = heard.get(name);
      if (event !== undefined) await announce(event, payload);
    },
    inspect() {
      return {
        ops: [...ops.values()].map(({ op, owner, chain }) => ({
          name: op.name,
          kind: op.kind,
          scope: op.scope,
          hooks: op.hooks,
          allow: op.allow,
          owner: owner?.plugin ?? null,
          doors: [...(op.internal ? [] : ["app"]), ...Object.keys(op.doors)],
          chain: chain.map(({ plugin, tier, failClosed }) => ({
            plugin,
            tier,
            failClosed,
          })),
        })),
        events: [...listeners].map(([name, list]) => ({
          name,
          listeners: list.map(({ plugin }) => plugin),
        })),
        slots: [...slots.values()].map(({ slot, entries }) => ({
          name: slot.name,
          pick: slot.pick,
          entries: entries.map(({ plugin }) => plugin),
        })),
        live: [...lives.values()].map(({ live: { name }, owner }) => ({
          name,
          owner,
        })),
        plugins: [...scopes].map(([id, { tier: held }]) => ({
          id,
          tier: held,
        })),
        contracts: [...contracts.values()].map(({ id, plugin, members }) => ({
          id,
          plugin,
          members: Object.keys(members),
        })),
      };
    },
  };
}
