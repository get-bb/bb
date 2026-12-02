import {
  definePlugin,
  deny,
  doc,
  fail,
  type ServerApi,
  threadHost,
  threads,
  timeline,
} from "@do-code/plugin";
import { hook, section, ToolTask } from "@do-code/plugin/agent";
import {
  type PendingRequest,
  PLAN_MODE_TOOLS,
  personalWorkspaceId,
  planModeAllows,
  planModeRefusal,
} from "@do-code/protocol";
import { connectors } from "../connectors/contract.ts";
import { machines } from "../machines/contract.ts";
import {
  type Ability,
  type ApprovalDecision,
  type ApprovalRule,
  approvals,
  type ListedTool,
  type RulesScope,
  type RulesState,
  type Subject,
  type ToolSource,
  type ToolsList,
  tools,
} from "./contract.ts";

/** How long an "allow once" waits for the agent to use it. */
const GRANT_TTL_MS = 15 * 60_000;
/** Answered requests kept for the record. */
const MAX_RESOLVED = 50;
const MAX_DETAIL = 600;
/**
 * How long a thread takes the workspace's rules as still so. The guard runs before every tool
 * call and the rules are kept in the workspace, so they are not fetched for each one.
 */
const RULES_TTL_MS = 3_000;

type Rules = Record<string, ApprovalRule>;
type ToolCall = { name: string; arguments: Record<string, unknown> };

type StoredRequest = {
  /** The tool call that raised it, so a retried call does not ask twice. */
  callKey: string;
  subjects: string[];
  title: string;
  detail: string;
  status: "pending" | "approved" | "denied";
  createdAt: number;
  resolvedAt: number | null;
  decision: ApprovalDecision | null;
  /** Who answered: anyone who writes in the thread may, and whoever can see it sees who did. */
  by: string | null;
};

type Grant = { subjects: string[]; expiresAt: number };

/**
 * The workspace's rules. They outlast its threads, so they are not kept in one. A person's own
 * rules are kept in their own workspace, beside that workspace's: they go with the person, to
 * the threads they own anywhere.
 */
const RulesDoc = doc<{ rules: Rules; locked?: string[]; personal?: Rules }>(
  "approvals.rules",
  () => ({ rules: {} }),
);

/** The rules a thread answers to: its workspace's, what is locked there, and its owner's own. */
type Held = { rules: Rules; locked: readonly string[]; personal: Rules };

/** What a thread has asked for, and what it has been let through once. */
const RequestsDoc = doc<{
  requests: Record<string, StoredRequest>;
  /** Passes for one use each, from "allow once". */
  grants: Record<string, Grant>;
  /**
   * What "always allow" lifted of a rule that asks, for this thread alone: where the rule was
   * not the answerer's to change, which is a member's answer to the workspace's rule, and
   * anyone's to the owner's own.
   */
  allowed?: string[];
}>("approvals.requests", () => ({ requests: {}, grants: {}, allowed: [] }));

/** What every deployment can set a rule for. Other plugins add their own to the slot. */
const ABILITIES: readonly Ability[] = [
  {
    id: "tool:bash",
    label: "Run commands",
    description: "",
    tools: ["bash"],
    default: "allow",
  },
  {
    id: "tool:files",
    label: "Create and change files",
    description: "Also applies to running commands, since a command can change files.",
    // A command can write any file.
    tools: ["write", "edit", "bash"],
    default: "allow",
  },
  { id: "tool:read", label: "Read files", description: "", tools: ["read"], default: "allow" },
];

/** What each built-in tool does, for naming a request. */
const TOOL_TITLES: Record<string, string> = {
  bash: "Run commands",
  write: "Create or overwrite a file",
  edit: "Edit a file",
  read: "Read files",
};

/** The tools that always run on a machine, whether or not the call names one. */
const MACHINE_TOOLS = new Set(["bash", "read", "write", "edit"]);

/**
 * From loosest to strictest. `deny` is "never": the tool is offered and a call is refused with
 * the reason. `off` is stricter: the model is not offered the tool at all, and a call that
 * arrives anyway is refused. For a machine, which is not a tool, the two come to the same.
 */
const RULES: readonly ApprovalRule[] = ["allow", "ask", "deny", "off"];
const SUBJECT = /^(tool|machine):[\w. -]{1,80}$/;
/**
 * The most rules one set of them keeps: a workspace's, or one person's own. Far more than there
 * are tools and machines, and a bound on what is kept for names nothing has.
 */
export const MAX_RULES = 256;
const strictest = (rules: readonly ApprovalRule[]): ApprovalRule =>
  rules.reduce<ApprovalRule>(
    (worst, rule) => (RULES.indexOf(rule) > RULES.indexOf(worst) ? rule : worst),
    "allow",
  );

const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** The part of a call's arguments a person would want to see before saying yes. */
function describe(args: Record<string, unknown>): string {
  const { machine: _machine, ...rest } = args;
  const lead = ["command", "path", "prompt", "content"].find(
    (key) => typeof rest[key] === "string",
  );
  const text =
    lead !== undefined && Object.keys(rest).length <= 2
      ? String(rest[lead])
      : Object.keys(rest).length === 0
        ? ""
        : JSON.stringify(rest, null, 1);
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
}

const whatOf = (request: { title: string; detail: string }) =>
  request.detail === "" ? request.title : `${request.title}: ${request.detail}`;

type Answered = { title: string; detail: string; decision: ApprovalDecision; by: string | null };

/**
 * Limits on what the agent does without asking. A rule can be set for something the agent can
 * do, or for one of the workspace's machines: allow, ask first, or never. With no rules, which is
 * the default, the agent is trusted with everything but the abilities that ask first until
 * someone says otherwise: the ones that spend money or give it more reach.
 *
 * "Ask" does not hold the agent's work open while people are away. The call is refused with an
 * explanation, the request is shown in the thread, and the answer is sent to the thread, where an
 * approval lets the agent's next attempt through.
 */
export const approvalsPlugin = definePlugin({
  manifest: {
    id: "approvals",
    name: "Approvals",
    description: "What the agent may do without asking: allow, ask first, or never.",
    core: true,
  },
  contracts: [approvals, tools],
  // A guard: its hook runs before every other plugin's.
  tier: "policy",
  server(bb: ServerApi) {
    for (const ability of ABILITIES) bb.add(approvals.ability, ability);
    bb.add(timeline.row, {
      kind: "approvals.answered",
      render(data) {
        const { title, detail, decision, by } = data as Answered;
        const who = by ?? "Someone";
        return {
          title:
            decision === "deny"
              ? `${who} did not allow: ${title}`
              : `${who} allowed${decision === "always" ? ", from now on" : ""}: ${title}`,
          ...(detail === "" ? {} : { detail }),
          status: decision === "deny" ? ("error" as const) : ("done" as const),
        };
      },
    });

    const abilityOf = (id: string) => bb.find(approvals.ability, id);
    /** The rule for a subject that nobody has set one for. */
    const defaultRule = (subject: string): ApprovalRule => abilityOf(subject)?.default ?? "allow";
    /** The rule a subject answers to: the one set for it, or its default. */
    const ruleOf = (rules: Readonly<Rules>, subject: string): ApprovalRule =>
      own(rules, subject) ?? defaultRule(subject);
    /**
     * What holds for a subject before a thread's modes: the workspace is the ceiling, so the
     * stricter of its rule and the owner's own, and its rule alone where it is locked.
     */
    const effectiveOf = (held: Held, subject: string): ApprovalRule => {
      const workspace = ruleOf(held.rules, subject);
      const personal = held.locked.includes(subject) ? undefined : own(held.personal, subject);
      return personal === undefined ? workspace : strictest([workspace, personal]);
    };
    /** The abilities every call of a tool exercises, whatever its arguments. */
    const wholeOf = (name: string): string[] => {
      const ids = bb
        .read(approvals.ability)
        .filter(
          (ability) =>
            ability.tools.includes(name) &&
            ability.actions === undefined &&
            ability.when === undefined,
        )
        .map((ability) => ability.id);
      return ids.length > 0 ? ids : [`tool:${name}`];
    };
    /** A tool's line in the list, by the rules alone. */
    const listed = (held: Held, name: string, description: string): ListedTool => {
      const abilities = wholeOf(name);
      const personal = abilities.flatMap((id) => own(held.personal, id) ?? []);
      return {
        name,
        description,
        ability: abilities.includes(`tool:${name}`) ? `tool:${name}` : abilities[0]!,
        abilities,
        workspaceRule: strictest(abilities.map((id) => ruleOf(held.rules, id))),
        personalRule: personal.length === 0 ? null : strictest(personal),
        effective: strictest(abilities.map((id) => effectiveOf(held, id))),
        locked: abilities.some((id) => held.locked.includes(id)),
      };
    };

    if (bb.realm === "app") {
      // The list is asked of a thread, since a thread is where tools are: the one named, or the
      // caller's latest in the workspace. With none, what can be said without one is said.
      bb.implement(tools.list, async ({ workspaceId, threadId }, { caller }) => {
        if (threadId !== undefined) return bb.call(tools.thread, { threadId });
        const mine = await bb
          .call(threads.list, { ...(workspaceId === undefined ? {} : { workspaceId }) })
          .then((result) => result.threads.find((thread) => thread.createdBy === caller.user))
          .catch(() => undefined);
        if (mine !== undefined) {
          const found = await bb.call(tools.thread, { threadId: mine.id }).catch(() => undefined);
          if (found !== undefined) return found;
        }
        const [workspace, personal] = await Promise.all([
          bb.call(approvals.rules, { ...(workspaceId === undefined ? {} : { workspaceId }) }),
          caller.user === null
            ? undefined
            : bb.call(approvals.held, { workspaceId: personalWorkspaceId(caller.user) }),
        ]);
        const held: Held = {
          rules: workspace.rules,
          locked: workspace.locked,
          personal: (personal?.personal ?? {}) as Rules,
        };
        const labels = new Map(
          bb
            .read(approvals.ability)
            .flatMap((ability) => ability.tools.map((tool) => [tool, ability.label] as const))
            .reverse(),
        );
        return {
          threadId: null,
          groups: [
            {
              source: { kind: "builtin" as const, id: "core", name: "Do Code" },
              tools: [...labels].reverse().map(([name, label]) => listed(held, name, label)),
            },
          ],
        };
      });
    }

    if (bb.realm === "workspace" && bb.workspace !== null) workspacePart(bb, bb.workspace);
    if (bb.realm === "thread" && bb.thread !== null && bb.workspace !== null) {
      threadPart(bb, bb.thread, bb.workspace);
    }

    function workspacePart(bb: ServerApi, workspace: NonNullable<ServerApi["workspace"]>) {
      const rulesDoc = workspace.doc(RulesDoc);

      /** A person's own rules are theirs alone, and kept in their own workspace. */
      const mine = (scope: RulesScope | undefined, user: string | null): RulesScope => {
        if (scope !== "personal") return "workspace";
        if (user === null || workspace.id !== personalWorkspaceId(user)) {
          fail(
            "invalid",
            "A person's own rules are kept in their own workspace: ask with that workspace's id, or with none.",
          );
        }
        return "personal";
      };

      /** Everything a rule can be set for right now, with the rules that are set. */
      const state = async (scope: RulesScope = "workspace"): Promise<RulesState> => {
        const kept = await rulesDoc.get();
        const set = scope === "personal" ? (kept.personal ?? {}) : kept.rules;
        // A machine nobody can list is still shown where it has a rule, so the rule can be lifted.
        const listed = await bb
          .call(machines.list, { workspaceId: workspace.id })
          .then((result) => result.machines.map((machine) => machine.name))
          .catch(() => [] as string[]);
        const ruled = Object.keys(set).flatMap((id) =>
          id.startsWith("machine:") ? [id.slice("machine:".length)] : [],
        );
        const subjects: Subject[] = [
          ...bb.read(approvals.ability).map((ability): Subject => ({
            id: ability.id,
            label: ability.label,
            ...(ability.description === "" ? {} : { description: ability.description }),
            kind: "tool",
            default: ability.default,
          })),
          ...[...new Set([...listed, ...ruled])].map((name): Subject => ({
            id: `machine:${name}`,
            label: `Work on ${name}`,
            kind: "machine",
            default: "allow",
          })),
        ];
        // A person's own are the ones they set, and nothing else: no default is theirs.
        if (scope === "personal") return { scope, rules: { ...set }, locked: [], subjects };
        // What is said here is what holds: the rules that were set, and the defaults that ask.
        const rules: Rules = {};
        for (const id of new Set([...Object.keys(set), ...subjects.map((subject) => subject.id)])) {
          const rule = ruleOf(set, id);
          if (rule !== "allow") rules[id] = rule;
        }
        return { scope, rules, locked: [...(kept.locked ?? [])], subjects };
      };

      bb.implement(approvals.rules, ({ scope }, { caller }) => state(mine(scope, caller.user)));

      bb.implement(approvals.held, async () => ({
        personal: { ...((await rulesDoc.get()).personal ?? {}) },
      }));

      bb.implement(approvals.setRules, async ({ rules: change, scope, locked }, { caller }) => {
        // The rules are for people to set: the agent does not lift its own.
        if (caller.door === "agent" || caller.user === null) {
          deny("Only a person can change what the agent may do without asking.");
        }
        const whose = mine(scope, caller.user);
        // The workspace's rules bind everyone in it, so they are an admin's to set.
        if (whose === "workspace" && caller.role === "member") {
          deny("Only an admin may change a workspace's rules. Your own rules are yours to set.");
        }
        if (whose === "personal" && locked !== undefined) {
          fail("invalid", "Only a workspace's rule can be locked.");
        }
        for (const subject of Object.keys(locked ?? {})) {
          if (!SUBJECT.test(subject)) {
            fail("invalid", `"${subject}" is not something a rule can be set for.`);
          }
        }
        for (const [subject, rule] of Object.entries(change)) {
          if (!SUBJECT.test(subject)) {
            fail("invalid", `"${subject}" is not something a rule can be set for.`);
          }
          if (!RULES.includes(rule)) fail("invalid", `A rule is one of: ${RULES.join(", ")}.`);
        }
        const defaults = Object.fromEntries(
          Object.keys(change).map((subject) => [subject, defaultRule(subject)]),
        );
        const tooMany = () =>
          fail("invalid", `At most ${MAX_RULES} rules are kept; take some away to set others.`);
        await rulesDoc.update((doc) => {
          if (whose === "personal") {
            const personal = { ...doc.personal };
            for (const [subject, rule] of Object.entries(change)) {
              // "Allow" is no opinion of one's own: the workspace's rule is the ceiling anyway.
              if (rule === "allow") delete personal[subject];
              else personal[subject] = rule;
            }
            if (Object.keys(personal).length > MAX_RULES) tooMany();
            doc.personal = personal;
            return;
          }
          const rules = { ...doc.rules };
          for (const [subject, rule] of Object.entries(change)) {
            // A rule that is the subject's default is not kept.
            if (rule === defaults[subject]) delete rules[subject];
            else rules[subject] = rule;
          }
          const held = new Set(doc.locked ?? []);
          for (const [subject, lock] of Object.entries(locked ?? {})) {
            if (lock) held.add(subject);
            else held.delete(subject);
          }
          if (Object.keys(rules).length > MAX_RULES || held.size > MAX_RULES) tooMany();
          doc.rules = rules;
          doc.locked = [...held].sort();
        });
        bb.emit(approvals.changed, { workspaceId: workspace.id });
        bb.changed(approvals.rules);
        return state(whose);
      });
    }

    function threadPart(
      bb: ServerApi,
      thread: NonNullable<ServerApi["thread"]>,
      workspace: NonNullable<ServerApi["workspace"]>,
    ) {
      const threadId = thread.id;
      const rulesDoc = workspace.doc(RulesDoc);
      const requestsDoc = thread.doc(RequestsDoc);

      let cached: { at: number; held: Held } | undefined;
      /** The rules this thread answers to: its workspace's, and its owner's own. */
      const rulesNow = async (fresh = false): Promise<Held> => {
        if (!fresh && cached !== undefined && bb.now() - cached.at < RULES_TTL_MS) {
          return cached.held;
        }
        const kept = await rulesDoc.get();
        const info = await thread.info();
        const home = info.createdBy === null ? null : personalWorkspaceId(info.createdBy);
        let personal: Rules = {};
        if (home === info.workspaceId) personal = { ...(kept.personal ?? {}) };
        else if (home !== null) {
          // Its owner's rules could not be read: the last that were are kept to, and the
          // workspace's hold either way.
          personal = await bb
            .call(approvals.held, { workspaceId: home })
            .then((result) => result.personal as Rules)
            .catch(() => cached?.held.personal ?? {});
        }
        const held = { rules: { ...kept.rules }, locked: [...(kept.locked ?? [])], personal };
        cached = { at: bb.now(), held };
        return held;
      };

      // What is off is not offered: a tool whose every call would be refused as switched off.
      // A call that comes anyway is refused by the guard below, which says whose rule it is.
      bb.add(threadHost.withheld, {
        list: async () => {
          const held = await rulesNow(true);
          return (await thread.tools())
            .map((tool) => tool.name)
            .filter((name) => wholeOf(name).some((id) => effectiveOf(held, id) === "off"));
        },
      });

      bb.implement(tools.thread, async (): Promise<ToolsList> => {
        const held = await rulesNow(true);
        const info = await thread.info();
        const kept = await requestsDoc.get();
        // A connector's tools are told apart by which connector they are of.
        const home = info.createdBy === null ? null : personalWorkspaceId(info.createdBy);
        const offered = await Promise.all(
          [info.workspaceId, ...(home === null || home === info.workspaceId ? [] : [home])].map(
            (workspaceId) =>
              bb
                .call(connectors.tools, { workspaceId })
                .then((result) => result.tools)
                .catch(() => []),
          ),
        );
        const connectorOf = new Map(offered.flat().map((tool) => [tool.name, tool]));
        const groups = new Map<string, { source: ToolSource; tools: ListedTool[] }>();
        for (const tool of await thread.tools()) {
          const connector =
            tool.source.id === "connectors" ? connectorOf.get(tool.name) : undefined;
          const source: ToolSource =
            connector === undefined
              ? tool.source
              : { kind: "connector", id: connector.connectorId, name: connector.connector };
          const line = listed(held, tool.name, tool.description);
          // The thread's mode, laid over what the rules say. What is off or never stays so.
          if (
            line.effective === "ask" &&
            line.abilities.every(
              (id) => effectiveOf(held, id) !== "ask" || (kept.allowed ?? []).includes(id),
            )
          ) {
            line.effective = "allow";
          }
          if (
            info.interactionMode === "plan" &&
            !PLAN_MODE_TOOLS.includes(tool.name) &&
            line.effective !== "off"
          ) {
            line.effective = "deny";
          }
          const key = `${source.kind}:${source.id}`;
          const group = groups.get(key) ?? { source, tools: [] };
          group.tools.push(line);
          groups.set(key, group);
        }
        return { threadId, groups: [...groups.values()] };
      });

      /** The abilities a call exercises: its own, and any it could stand in for. */
      const abilitiesOf = (call: ToolCall): string[] => {
        const action = call.arguments.action;
        const ids = bb
          .read(approvals.ability)
          .filter(
            (ability) =>
              ability.tools.includes(call.name) &&
              (ability.actions === undefined ||
                (typeof action === "string" && ability.actions.includes(action))) &&
              ability.when?.(call.arguments) !== false,
          )
          .map((ability) => ability.id);
        // A tool with no ability of its own can still be given a rule by name.
        return ids.length > 0 ? ids : [`tool:${call.name}`];
      };

      /** The machine a call would run on: the one it names, or the one it means by naming none. */
      const machineOf = async (
        call: ToolCall,
      ): Promise<{ name: string; named: boolean } | null> => {
        const target = call.arguments.machine;
        if (typeof target === "string" && target.trim() !== "") {
          return { name: target.trim(), named: true };
        }
        if (!MACHINE_TOOLS.has(call.name)) return null;
        const current = await bb.call(machines.current, { threadId });
        return current.machine === null ? null : { name: current.machine.name, named: false };
      };

      /** What a call touches, as subjects rules can be set for, and what to call it when asking. */
      const subjectsOf = async (call: ToolCall, rules: Rules) => {
        const subjects = abilitiesOf(call);
        let title = TOOL_TITLES[call.name] ?? `Use ${call.name}`;
        // Where no machine has a rule there is no need to know which one this is.
        if (Object.keys(rules).some((id) => id.startsWith("machine:"))) {
          const machine = await machineOf(call);
          if (machine !== null) {
            subjects.push(`machine:${machine.name}`);
            // Said where the call says it: a call that names none means the one it works on.
            if (machine.named) title = `${title} on ${machine.name}`;
          }
        }
        return { subjects, title };
      };

      const check = async (call: ToolCall): Promise<{ block: string } | undefined> => {
        // The thread's mode is read at each call, so a change holds from the next one.
        const modes = await thread.info();
        if (modes.interactionMode === "plan" && !planModeAllows(call.name, call.arguments)) {
          // The thread refuses this itself, in the same words. Said here as well, so that a
          // call that reached the guard is never let through by it.
          return { block: planModeRefusal(call.name) };
        }
        const held = await rulesNow();
        // What holds by the rules, for everything either the workspace or the owner set one for.
        const base: Rules = {};
        for (const subject of new Set([
          ...Object.keys(held.rules),
          ...Object.keys(held.personal),
        ])) {
          base[subject] = effectiveOf(held, subject);
        }
        const kept = Object.keys(base).length === 0 ? null : await requestsDoc.get();
        const rules: Rules = { ...base };
        // A rule that asks, lifted for this thread by a person's "always allow".
        for (const subject of kept?.allowed ?? []) {
          if (own(base, subject) === "ask") rules[subject] = "allow";
        }
        // No rules, and nothing that asks unless told otherwise: nothing to look up, which is
        // nearly every call in a default workspace.
        if (
          Object.keys(rules).length === 0 &&
          abilitiesOf(call).every((id) => defaultRule(id) === "allow")
        ) {
          return undefined;
        }
        let touched: Awaited<ReturnType<typeof subjectsOf>>;
        try {
          touched = await subjectsOf(call, rules);
        } catch {
          // A rule on a machine cannot be kept without knowing where the call would run.
          return {
            block:
              "This could not be checked against the workspace's permissions, because the machine it would run on could not be told. Name the machine in the call, or try again.",
          };
        }
        const { subjects, title: what } = touched;
        const governed = subjects.filter((subject) => ruleOf(rules, subject) !== "allow");
        const decision = strictest(governed.map((subject) => ruleOf(rules, subject)));
        if (decision === "allow") return undefined;
        if (decision === "off") {
          // Whose rule it is: the workspace's holds for everyone in it, and where it leaves
          // the tool on, it is the rule the thread's owner set for their own threads.
          const whose = governed.some((subject) => ruleOf(held.rules, subject) === "off")
            ? "the workspace's rule"
            : "the thread owner's own rule";
          return {
            block: `\`${call.name}\` is switched off in Tools settings, by ${whose}, and was not run (${what}). Do not look for another way to do the same thing. If it matters, tell the people in the thread that it is switched off in Tools settings.`,
          };
        }
        if (decision === "deny") {
          return {
            block: `This has been switched off for this workspace (${what}). Do not look for another way to do the same thing. If it matters, tell the people in the thread that it is switched off in Tools.`,
          };
        }

        // There is nobody to ask in a thread that no person stands behind. A thread that another
        // thread started for a person does ask: its request is listed on the thread that started
        // it (plugins/subthreads), and whoever may answer there answers it here.
        const info = await thread.info();
        if (info.createdBy === null && info.answering === null) {
          return {
            block: `This thread cannot do this (${what}): it needs approval, and only a conversation with a person can ask for that. Say in your answer what you would have done.`,
          };
        }

        const asking = [...governed].sort();
        const callKey = `${call.name}:${JSON.stringify(call.arguments)}`;
        const now = bb.now();
        // Made out here: the change below may run more than once.
        const newId = `a${crypto.randomUUID().slice(0, 8)}`;
        const detail = describe(call.arguments);
        const outcome = await requestsDoc.update((doc) => {
          doc.grants ??= {};
          for (const [id, grant] of Object.entries(doc.grants)) {
            if (grant.expiresAt <= now) delete doc.grants[id];
          }
          // A pass from "allow once" covers this call if it covers everything this call asks about.
          const pass = Object.entries(doc.grants).find(([, grant]) =>
            asking.every((subject) => grant.subjects.includes(subject)),
          );
          if (pass !== undefined) {
            delete doc.grants[pass[0]];
            return { allowed: true as const };
          }
          // The same call again, by a retry or an impatient model, is the same question.
          const existing = Object.values(doc.requests).some(
            (request) => request.status === "pending" && request.callKey === callKey,
          );
          if (existing) return { allowed: false as const };
          doc.requests[newId] = {
            callKey,
            subjects: asking,
            title: what,
            detail,
            status: "pending",
            createdAt: now,
            resolvedAt: null,
            decision: null,
            by: null,
          };
          return { allowed: false as const };
        });
        if (outcome.allowed) return undefined;
        return {
          block: `This needs a person's approval first (${what}), and the people in this thread have now been asked. Stop here: do not try it again and do not look for another way to do the same thing. Say in a sentence what you want to do and why, then wait. You will be told when someone has answered.`,
        };
      };

      const pending = async (): Promise<PendingRequest[]> =>
        Object.entries((await requestsDoc.get()).requests)
          .filter(([, request]) => request.status === "pending")
          .map(([id, request]): PendingRequest => ({
            id,
            plugin: "approvals",
            kind: "approval",
            title: request.title,
            detail: request.detail,
            data: { subjects: request.subjects },
            actions: [
              { id: "once", label: "Allow once", tone: "primary" },
              { id: "always", label: "Always allow" },
              { id: "deny", label: "Don't allow", tone: "danger" },
            ],
            answer: approvals.answer.name,
            createdAt: request.createdAt,
          }))
          .sort((a, b) => a.createdAt - b.createdAt);

      bb.add(threadHost.requests, {
        id: "approvals",
        list: pending,
        watch: async (listener) => (await requestsDoc.watch?.(listener)) ?? (() => {}),
      });

      /**
       * Record a person's answer and tell the agent, in the thread it asked from. An approval
       * lets its next attempt at the same kind of thing through; "always" also lifts the
       * workspace's rules that asked. Anyone who can see the thread may answer, and the agent and
       * the others are told who did.
       */
      bb.implement(approvals.answer, async ({ requestId, action: decision }, { caller }) => {
        // The agent does not answer what it asked.
        if (caller.door === "agent" || caller.user === null) {
          deny("Only a person can answer a request for approval.");
        }
        const by = caller.user;
        const asked = own((await requestsDoc.get()).requests, requestId);
        if (asked === undefined) fail("not_found", "There is no such request in this thread.");
        if (asked!.status !== "pending")
          fail("conflict", "That request has already been answered.");
        // What the workspace asked about is lifted in the workspace.
        const ofRules = asked!.subjects;
        const held = decision === "always" && ofRules.length > 0 ? await rulesNow(true) : null;
        // The workspace's rules are an admin's to change. Anyone else's "always" holds for this
        // thread, as does anyone's where it is the owner's own rule that asks.
        const ofWorkspace =
          held === null || caller.role === "member"
            ? []
            : ofRules.filter((subject) => ruleOf(held.rules, subject) === "ask");
        const ofThread =
          held === null
            ? []
            : ofRules.filter(
                (subject) =>
                  !ofWorkspace.includes(subject) ||
                  effectiveOf(
                    { ...held, rules: { ...held.rules, [subject]: "allow" } },
                    subject,
                  ) === "ask",
              );
        if (decision === "always" && ofThread.length > 0) {
          await requestsDoc.update((doc) => {
            doc.allowed = [...new Set([...(doc.allowed ?? []), ...ofThread])];
          });
        }
        if (decision === "always" && ofWorkspace.length > 0) {
          const defaults = Object.fromEntries(
            ofWorkspace.map((subject) => [subject, defaultRule(subject)]),
          );
          await rulesDoc.update((doc) => {
            for (const subject of ofWorkspace) {
              // Allowed from here on: said outright where the default would ask again.
              if (defaults[subject] === "allow") delete doc.rules[subject];
              else doc.rules[subject] = "allow";
            }
          });
          cached = undefined;
          bb.emit(approvals.changed, { workspaceId: workspace.id });
        }
        const now = bb.now();
        const request = await requestsDoc.update((doc) => {
          const found = own(doc.requests, requestId);
          if (found === undefined || found.status !== "pending") return undefined;
          found.status = decision === "deny" ? "denied" : "approved";
          found.resolvedAt = now;
          found.decision = decision;
          found.by = by;
          if (decision !== "deny") {
            doc.grants ??= {};
            doc.grants[requestId] = {
              subjects: [...found.subjects],
              expiresAt: now + GRANT_TTL_MS,
            };
          }
          // Keep a short record of what was answered; drop the oldest beyond it.
          const resolved = Object.entries(doc.requests)
            .filter(([, entry]) => entry.status !== "pending")
            .sort(([, a], [, b]) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0));
          for (const [old] of resolved.slice(MAX_RESOLVED)) delete doc.requests[old];
          return { title: found.title, detail: found.detail };
        });
        if (request === undefined) fail("conflict", "That request has already been answered.");

        // The name of whoever answered, which is what the others and the agent are told.
        const name = by === null ? null : ((await bb.person(by))?.name ?? null);
        const who = name === null ? "A person in this workspace" : name;
        const verdict = decision === "deny" ? "Not allowed" : "Approved";
        const note =
          decision === "deny"
            ? `${who} said no to this. Do not do it, and do not do the same thing another way. Carry on without it, or ask what they would prefer.`
            : `${who} approved this${
                decision === "always" ? ", and you no longer need to ask for it" : ""
              }. Do it now, exactly as you asked, and carry on with what you were doing.`;
        const data: Answered = {
          title: request!.title,
          detail: request!.detail,
          decision,
          by: name ?? by,
        };
        await thread.report({
          kind: "approvals.answered",
          data,
          note: `${verdict}: ${whatOf(request!)}\n${note}`,
          key: requestId,
        });
        return { ok: true as const };
      });

      // Take back what the thread asked for and was not answered, when its work has been stopped.
      bb.on(threads.stop, async (input, next) => {
        const result = await next(input);
        const now = bb.now();
        await requestsDoc
          .update((doc) => {
            for (const request of Object.values(doc.requests)) {
              if (request.status !== "pending") continue;
              request.status = "denied";
              request.resolvedAt = now;
            }
          })
          .catch((error: unknown) => bb.log.warn("Requests could not be withdrawn", { error }));
        return result;
      });

      bb.agent.extend({
        hooks: [
          hook(ToolTask, {
            beforeTool: (call) =>
              check({
                name: call.name,
                arguments: (call.arguments ?? {}) as ToolCall["arguments"],
              }),
          }),
        ],
        sections: [
          section("approvals", () =>
            [
              "The people of this workspace decide what you may do without asking: for each kind of thing, it is allowed, you must ask first, or it is switched off. You do not need to ask before trying something: try it, and a call that is not allowed is refused with the reason.",
              "When a call is refused because it needs approval, the people in this thread have been asked. Stop there: say in a sentence what you want to do and why, and wait. You will be told when someone has answered, and an approval lets your next attempt through. When a call is refused because it is switched off, tell them so if it matters.",
              "Either way, do not try the same call again and do not look for another way to do the same thing: a rule is about what happens, not about which tool does it.",
            ].join("\n"),
          ),
        ],
      });
    }
  },
});
