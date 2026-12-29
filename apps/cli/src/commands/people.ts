import { hostname } from "node:os";
import { isLoopbackHostname } from "@bb/config/loopback";
import {
  accessRoleSchema,
  permissionModeSchema,
  permissionModeValues,
  type AccessRole,
  type PermissionMode,
} from "@bb/domain";
import type { BbSdkAreas, Person, PlaceAccessResponse } from "@bb/sdk";
import { createNodeDpopSigner, generateDpopPrivateJwk } from "@bb/sdk/node";
import { Command } from "commander";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { outputJson } from "../command-result.js";
import {
  saveServerCredential,
  serverCredentialsPath,
  serverOrigin,
} from "../server-credentials.js";
import { columnWidths, printBorderlessTable } from "../table.js";
import { resolveMachineId } from "./machine.js";

interface JsonOptions {
  json?: boolean;
}

interface PlaceOptions extends JsonOptions {
  thread?: string;
  project?: string;
}

interface InviteOptions extends PlaceOptions {
  role: string;
  for?: string;
  uses?: string;
  days?: string;
  url?: string;
}

const ROLE_HELP =
  "viewer reads, editor also writes and runs commands, admin also shares and deletes";

const ACTIONS: Record<string, string> = {
  "person-joined": "joined",
  "person-removed": "removed",
  "invite-created": "made an invite",
  "invite-revoked": "took an invite back",
  "role-given": "gave a role",
  "role-removed": "took a role away",
  "thread-machines": "chose the machines of a thread",
  "made-private": "made private",
  "made-shared": "made visible again",
  "machine-shared": "shared a machine",
  "machine-unshared": "stopped sharing a machine",
  "plugin-audience": "changed who can use a plugin",
};

const time = (ms: number) => new Date(ms).toLocaleString();

const placeOf = ({ project, thread }: PlaceOptions) => ({
  ...(project === undefined ? {} : { projectId: project }),
  ...(thread === undefined ? {} : { threadId: thread }),
});

function parseLimit(
  value: string | undefined,
): PermissionMode | null | undefined {
  if (value === undefined || value === "none")
    return value === undefined ? undefined : null;
  const parsed = permissionModeSchema.safeParse(value);
  if (!parsed.success)
    throw new Error(
      `Expected one of ${permissionModeValues.join(", ")} or none, got "${value}"`,
    );
  return parsed.data;
}

function parseRole(value: string): AccessRole {
  const parsed = accessRoleSchema.safeParse(value);
  if (!parsed.success)
    throw new Error(`Expected viewer, editor or admin, got "${value}"`);
  return parsed.data;
}

function parseCount(name: string, value: string | undefined) {
  if (value === undefined) return undefined;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1)
    throw new Error(`${name} takes a whole number above 0, got "${value}"`);
  return count;
}

const people = (sdk: Pick<BbSdkAreas, "experimental_people">) =>
  sdk.experimental_people;

/** By ID, or by a name that only one person has. */
function findPerson(all: readonly Person[], wanted: string): Person {
  const present = all.filter(({ removedAt }) => removedAt === null);
  const byId = present.find(({ id }) => id === wanted);
  if (byId !== undefined) return byId;
  const named = present.filter(
    ({ name }) => name.toLowerCase() === wanted.toLowerCase(),
  );
  if (named.length === 1) return named[0]!;
  throw new Error(
    named.length === 0
      ? `Nobody here is called "${wanted}". Run \`bb people list\`.`
      : `Several people are called "${wanted}". Use an ID: ${named.map(({ id }) => id).join(", ")}`,
  );
}

function table(head: string[], rows: string[][]): void {
  printBorderlessTable(
    {
      head,
      colWidths: columnWidths(
        rows,
        head.map((title) => title.length),
      ),
      trimTrailingWhitespace: true,
    },
    rows,
  );
}

function describeMachines({ machines, threadMachines }: PlaceAccessResponse) {
  if (threadMachines === null) return null;
  const names = new Map(
    [...machines, ...threadMachines.always, ...threadMachines.chosen].map(
      ({ id, name }) => [id, name],
    ),
  );
  return names.size === 0
    ? `No machines are chosen for this thread, so its agents can't run commands while somebody else can write to it. Choose with: bb people machines <name...> --thread <id>${
        threadMachines.suggested.length === 0
          ? ""
          : `. Used here so far: ${threadMachines.suggested.map(({ name }) => name).join(", ")}`
      }`
    : `Every Editor and Admin here can run any command on ${[...names.values()].join(", ")}, through the agents.`;
}

function printAccess(
  access: PlaceAccessResponse,
  all: readonly Person[],
): void {
  const nameOf = new Map(all.map(({ id, name }) => [id, name]));
  console.log(
    `${access.place.title}${access.private ? " (private)" : ""}: you are ${access.role}.`,
  );
  const because = {
    here: "given here",
    owner: "owner of this bb",
    maker: "started it",
    parent: "through the parent thread",
    project: "through the project",
    bb: "through the whole bb",
  };
  table(
    ["Person", "Role", "Why"],
    access.people.map(({ from, personId, role }) => [
      nameOf.get(personId) ?? personId,
      role,
      because[from],
    ]),
  );
  if (access.invites.length > 0)
    console.log(
      `Open invites: ${access.invites.map(({ id, role }) => `${id} (${role})`).join(", ")}`,
    );
  const machines = describeMachines(access);
  if (machines !== null) console.log(machines);
  else if (access.machines.length > 0)
    console.log(
      `Agents of an Editor run commands on ${access.machines.map(({ name }) => name).join(", ")}.`,
    );
}

/** The addresses where somebody else can open this bb. */
async function addresses(
  sdk: BbSdkAreas,
  serverUrl: string,
  asked: string | undefined,
): Promise<string[]> {
  if (asked !== undefined) return [new URL(asked).origin];
  const { routes } = await sdk.system.config();
  const known = routes.map(({ url }) => new URL(url).origin);
  if (!isLoopbackHostname(new URL(serverUrl).hostname))
    known.unshift(new URL(serverUrl).origin);
  return [...new Set(known)];
}

/** An invite is a link, or only the part after its #. */
function readInvite(value: string): { origin: string | null; token: string } {
  if (!/^https?:\/\//iu.test(value)) return { origin: null, token: value };
  const url = new URL(value);
  const token = url.hash.replace(/^#/u, "");
  if (token === "")
    throw new Error(
      "This link has no invite in it. Copy it again, with the #.",
    );
  return { origin: url.origin, token };
}

export function registerPeopleCommands(
  program: Command,
  getUrl: () => string,
): void {
  const group = program
    .command("people")
    .description(
      "Share this bb with other people, and choose what each may do",
    );
  const json = ["--json", "Print machine-readable JSON output"] as const;
  const thread = [
    "--thread <id>",
    "For one thread and its child threads",
  ] as const;
  const project = [
    "--project <id>",
    "For one project and its threads",
  ] as const;

  group
    .command("list")
    .description("List who uses this bb")
    .option("--all", "Also list people who were removed")
    .option(...json)
    .action(
      action(async (opts: JsonOptions & { all?: boolean }) => {
        const { people: all } = await people(createCliBbSdk(getUrl())).list();
        const shown = opts.all
          ? all
          : all.filter(({ removedAt }) => removedAt === null);
        if (outputJson(opts, { people: shown })) return;
        table(
          ["Name", "ID", "Is"],
          shown.map(({ id, isOwner, name, removedAt }) => [
            name,
            id,
            isOwner ? "owner" : removedAt === null ? "member" : "removed",
          ]),
        );
      }),
    );

  group
    .command("me")
    .description("Show who you are here, and your role on the whole bb")
    .option(...json)
    .action(
      action(async (opts: JsonOptions) => {
        const me = await people(createCliBbSdk(getUrl())).me();
        if (outputJson(opts, me)) return;
        console.log(
          me.person === null
            ? "This agent works for several people, so it is none of them."
            : `${me.person.name} (${me.person.id})${me.person.isOwner ? ", the owner of this bb" : ""}`,
        );
        console.log(`Role on the whole bb: ${me.role ?? "none"}`);
        if (me.sharing === "off")
          console.log(
            "Sharing is off. The owner turns it on with `bb settings experiment sharing true`.",
          );
        if (me.sharing === "needs-sign-in")
          console.log(
            "Sharing waits for Require sign-in: `bb access require-sign-in on`.",
          );
      }),
    );

  group
    .command("invite")
    .description(
      `Make a link that lets someone in (${ROLE_HELP}). Without --thread or --project it is for the whole bb`,
    )
    .requiredOption("--role <role>", "viewer, editor or admin")
    .option(...thread)
    .option(...project)
    .option("--for <name>", "Who it is for, for your own list")
    .option("--uses <count>", "How many people can use it (1)")
    .option("--days <count>", "How long it works, up to 30 days (7)")
    .option("--url <origin>", "The address of this bb to put in the link")
    .option(...json)
    .action(
      action(async (opts: InviteOptions) => {
        const serverUrl = getUrl();
        const sdk = createCliBbSdk(serverUrl);
        const created = await people(sdk).createInvite({
          ...placeOf(opts),
          role: parseRole(opts.role),
          note: opts.for,
          maxUses: parseCount("--uses", opts.uses),
          days: parseCount("--days", opts.days),
        });
        const links = (await addresses(sdk, serverUrl, opts.url)).map(
          (origin) => origin + created.path,
        );
        if (outputJson(opts, { ...created, links })) return;
        const { expiresAt, id, place, role } = created.invite;
        console.log(`Invite ${id}: ${role} on ${place.title}`);
        if (links.length === 0)
          console.log(
            `No other device can reach this bb yet. Put ${created.path} after its address once one can.`,
          );
        for (const link of links) console.log(link);
        console.log(
          `It works until ${time(expiresAt)}. Send it only to the person it is for: whoever opens it first gets in.`,
        );
        if (place.level === "thread" && role !== "viewer") {
          const machines = describeMachines(
            await people(sdk).access({ threadId: place.id }),
          );
          if (machines !== null) console.log(machines);
        }
      }),
    );

  group
    .command("invites")
    .description("List the invites that can still be used")
    .option(...json)
    .action(
      action(async (opts: JsonOptions) => {
        const result = await people(createCliBbSdk(getUrl())).listInvites();
        if (outputJson(opts, result)) return;
        if (result.invites.length === 0) return console.log("No open invites.");
        table(
          ["ID", "For", "Role", "Place", "Used", "Until"],
          result.invites.map((invite) => [
            invite.id,
            invite.note,
            invite.role,
            invite.place.title,
            `${invite.uses}/${invite.maxUses}`,
            time(invite.expiresAt),
          ]),
        );
      }),
    );

  group
    .command("revoke-invite <id>")
    .description("Take an invite back, so nobody can use it any more")
    .option(...json)
    .action(
      action(async (id: string, opts: JsonOptions) => {
        const result = await people(createCliBbSdk(getUrl())).revokeInvite({
          inviteId: id,
        });
        if (outputJson(opts, { id, ...result })) return;
        console.log(`Invite ${id} no longer works.`);
      }),
    );

  group
    .command("join <link>")
    .description("Join a bb with an invite, and sign this CLI in there")
    .requiredOption("--name <name>", "Your name, as others will see it")
    .option("--label <label>", "Name of this device in your list of devices")
    .option(...json)
    .action(
      action(
        async (
          link: string,
          opts: JsonOptions & { name: string; label?: string },
        ) => {
          const { origin, token } = readInvite(link);
          const serverUrl = origin ?? getUrl();
          const privateJwk = generateDpopPrivateJwk();
          const joined = await people(createCliBbSdk(serverUrl)).joinDevice({
            token,
            name: opts.name,
            label: opts.label ?? `bb CLI on ${hostname()}`,
            signer: createNodeDpopSigner(privateJwk),
          });
          if (joined.signIn?.kind === "device")
            saveServerCredential(serverUrl, {
              privateJwk,
              accessToken: joined.signIn.accessToken,
              accessTokenExpiresAt: joined.signIn.accessTokenExpiresAt,
              credentialId: joined.signIn.credential.id,
              label: joined.signIn.credential.label,
            });
          const server = serverOrigin(serverUrl);
          const { person, place } = joined;
          if (outputJson(opts, { server, person, place })) return;
          console.log(`You are in, ${person.name}: ${place.title}.`);
          if (joined.signIn !== null)
            console.log(`The sign-in is stored in ${serverCredentialsPath()}.`);
          console.log(`Use it with BB_SERVER_URL=${server}.`);
        },
      ),
    );

  group
    .command("access")
    .description(
      "Show who can reach a thread, a project or the whole bb, and why",
    )
    .option(...thread)
    .option(...project)
    .option(...json)
    .action(
      action(async (opts: PlaceOptions) => {
        const area = people(createCliBbSdk(getUrl()));
        const [access, { people: all }] = await Promise.all([
          area.access(placeOf(opts)),
          area.list(),
        ]);
        if (outputJson(opts, access)) return;
        printAccess(access, all);
      }),
    );

  group
    .command("give <person> <role>")
    .description(
      `Give someone who is here a role on a thread, a project or the whole bb (${ROLE_HELP}). "none" takes away what was given there`,
    )
    .option(...thread)
    .option(...project)
    .option(...json)
    .action(
      action(async (person: string, role: string, opts: PlaceOptions) => {
        const area = people(createCliBbSdk(getUrl()));
        const { people: all } = await area.list();
        const access = await area.setRole({
          ...placeOf(opts),
          personId: findPerson(all, person).id,
          role: role === "none" ? null : parseRole(role),
        });
        if (outputJson(opts, access)) return;
        printAccess(access, all);
      }),
    );

  group
    .command("private <state>")
    .description(
      "Hide a thread or a project (on), or show it again (off). While it is on, only people who were given it, its maker and Admins of the whole bb see it",
    )
    .option(...thread)
    .option(...project)
    .option(...json)
    .action(
      action(async (state: string, opts: PlaceOptions) => {
        if (state !== "on" && state !== "off")
          throw new Error(`Expected "on" or "off", got "${state}"`);
        if (opts.thread === undefined && opts.project === undefined)
          throw new Error(
            "Say which one, with --thread <id> or --project <id>",
          );
        const area = people(createCliBbSdk(getUrl()));
        const access = await area.setPrivate({
          ...placeOf(opts),
          private: state === "on",
        });
        if (outputJson(opts, access)) return;
        printAccess(access, (await area.list()).people);
      }),
    );

  group
    .command("machines [machines...]")
    .description(
      "Choose the shared machines of a thread, by name or ID, or none. Everyone who can write to it can run any command on them, through its agents. Without machines, show them",
    )
    .requiredOption(...thread)
    .option(...json)
    .action(
      action(
        async (machines: string[], opts: JsonOptions & { thread: string }) => {
          const sdk = createCliBbSdk(getUrl());
          if (machines.length > 1 && machines.includes("none"))
            throw new Error('Name the machines, or say "none" alone');
          const hosts = await sdk.hosts.list();
          const access =
            machines.length === 0
              ? await people(sdk).access({ threadId: opts.thread })
              : await people(sdk).setMachines({
                  threadId: opts.thread,
                  hostIds: machines
                    .filter((name) => name !== "none")
                    .map((name) => resolveMachineId(hosts, name)),
                });
          if (outputJson(opts, access)) return;
          console.log(
            describeMachines(access) ??
              "You can only read this thread, so you can't use its machines.",
          );
        },
      ),
    );

  group
    .command("rename <name>")
    .description("Change your name, or as the owner somebody else's")
    .option("--person <person>", "Whose name, by ID or current name (yours)")
    .option(...json)
    .action(
      action(async (name: string, opts: JsonOptions & { person?: string }) => {
        const area = people(createCliBbSdk(getUrl()));
        const person =
          opts.person === undefined
            ? (await area.me()).person
            : findPerson((await area.list()).people, opts.person);
        if (person === null)
          throw new Error("Say whose name to change, with --person <id>");
        const renamed = await area.rename({ personId: person.id, name });
        if (outputJson(opts, renamed)) return;
        console.log(`${person.name} is now called ${renamed.name}.`);
      }),
    );

  group
    .command("remove <person>")
    .description(
      "Remove someone from this bb and sign out all their devices. Their threads and messages stay",
    )
    .option(...json)
    .action(
      action(async (wanted: string, opts: JsonOptions) => {
        const area = people(createCliBbSdk(getUrl()));
        const person = findPerson((await area.list()).people, wanted);
        const result = await area.remove({ personId: person.id });
        if (outputJson(opts, { id: person.id, ...result })) return;
        console.log(`${person.name} no longer has access to this bb.`);
      }),
    );

  group
    .command("here")
    .description("Show who has bb open now, and which threads")
    .option(...json)
    .action(
      action(async (opts: JsonOptions) => {
        const area = people(createCliBbSdk(getUrl()));
        const [present, { people: all }] = await Promise.all([
          area.presence(),
          area.list(),
        ]);
        if (outputJson(opts, present)) return;
        if (present.people.length === 0)
          return console.log("Nobody has bb open.");
        const nameOf = new Map(all.map(({ id, name }) => [id, name]));
        for (const { personId, threadIds } of present.people)
          console.log(
            `${nameOf.get(personId) ?? personId}${threadIds.length === 0 ? "" : `: ${threadIds.join(", ")}`}`,
          );
      }),
    );

  group
    .command("questions")
    .description(
      "List the questions and approvals that agents wait for, and whose message each one is about",
    )
    .option("--mine", "Only those about a message of yours")
    .option(...json)
    .action(
      action(async (opts: JsonOptions & { mine?: boolean }) => {
        const area = people(createCliBbSdk(getUrl()));
        const [open, { people: all }, me] = await Promise.all([
          area.questions(),
          area.list(),
          area.me(),
        ]);
        const questions = open.questions.filter(
          ({ personId }) => !opts.mine || personId === me.person?.id,
        );
        if (outputJson(opts, { questions })) return;
        if (questions.length === 0)
          return console.log("No agent waits for an answer.");
        const nameOf = new Map(all.map(({ id, name }) => [id, name]));
        table(
          ["Thread", "ID", "Asks", "Since"],
          questions.map((question) => [
            question.threadTitle,
            question.threadId,
            nameOf.get(question.personId) ?? question.personId,
            time(question.askedAt),
          ]),
        );
      }),
    );

  group
    .command("log")
    .description("Show who gave whom access, newest first")
    .option("--limit <count>", "How many entries, up to 200 (50)")
    .option("--before <id>", "Continue after an earlier page")
    .option(...json)
    .action(
      action(
        async (opts: JsonOptions & { limit?: string; before?: string }) => {
          const result = await people(createCliBbSdk(getUrl())).log({
            limit: parseCount("--limit", opts.limit),
            before: parseCount("--before", opts.before),
          });
          if (outputJson(opts, result)) return;
          for (const entry of result.entries)
            console.log(
              [
                time(entry.at),
                ...(entry.action === "person-joined"
                  ? [entry.subject?.name, ACTIONS[entry.action]]
                  : [
                      entry.actor?.name ?? "bb",
                      ACTIONS[entry.action] ?? entry.action,
                      entry.subject?.name,
                    ]),
                entry.role,
                entry.place?.title ?? entry.detail,
              ]
                .filter((part) => part !== undefined && part !== null)
                .join(" · "),
            );
          if (result.nextBefore !== null)
            console.log(`More: bb people log --before ${result.nextBefore}`);
        },
      ),
    );

  group
    .command("say <text>")
    .description(
      "Write to the people in a thread. The agent isn't started, and reads it with the next message to it",
    )
    .requiredOption("--thread <id>", "The thread")
    .option(...json)
    .action(
      action(async (text: string, opts: JsonOptions & { thread: string }) => {
        const result = await people(createCliBbSdk(getUrl())).writeNote({
          threadId: opts.thread,
          text,
        });
        if (outputJson(opts, result)) return;
        console.log("Written for the people in this thread.");
      }),
    );

  group
    .command("shared")
    .description(
      "List the machines and plugins, and whether other people can use them",
    )
    .option(...json)
    .action(
      action(async (opts: JsonOptions) => {
        const shared = await people(createCliBbSdk(getUrl())).shared();
        if (outputJson(opts, shared)) return;
        table(
          ["What", "ID", "Name", "For"],
          [
            ...shared.machines.map(({ id, name, shared: open }) => [
              "machine",
              id,
              name,
              open ? "everyone who can write in a project" : "its owner",
            ]),
            ...shared.plugins.map(({ audience, id, name }) => [
              "plugin",
              id,
              name,
              audience,
            ]),
          ],
        );
      }),
    );

  group
    .command("share-machine <host-id> [state]")
    .description(
      "Let other people start threads on a machine (on), or keep it for its owner (off)",
    )
    .option(
      "--limit <mode>",
      `The most that agents may do there in threads other people write in: ${permissionModeValues.join(", ")}, or none`,
    )
    .option(...json)
    .action(
      action(
        async (
          hostId: string,
          state: string | undefined,
          opts: JsonOptions & { limit?: string },
        ) => {
          if (state !== undefined && state !== "on" && state !== "off")
            throw new Error(`Expected "on" or "off", got "${state}"`);
          if (state === undefined && opts.limit === undefined)
            throw new Error("Say on, off or --limit <mode>");
          const limit = parseLimit(opts.limit);
          const change = {
            ...(state === undefined ? {} : { shared: state === "on" }),
            ...(limit === undefined ? {} : { maxPermissionMode: limit }),
          };
          const result = await people(createCliBbSdk(getUrl())).shareMachine({
            hostId,
            ...change,
          });
          if (outputJson(opts, { hostId, ...change, ...result })) return;
          if (state !== undefined)
            console.log(
              state === "on"
                ? "People who can write in a project here can now use this machine."
                : "Only its owner and Admins can start new work on this machine now.",
            );
          if (limit !== undefined)
            console.log(
              limit === null
                ? "Threads with other people have the same limit as yours there."
                : `Agents in threads that other people write in run with ${limit} at most.`,
            );
        },
      ),
    );

  group
    .command("share-plugin <plugin-id> <audience>")
    .description(
      "Choose who can use a plugin: everyone (as its author allows) or owner",
    )
    .option(...json)
    .action(
      action(async (pluginId: string, audience: string, opts: JsonOptions) => {
        if (audience !== "everyone" && audience !== "owner")
          throw new Error(`Expected "everyone" or "owner", got "${audience}"`);
        const result = await people(createCliBbSdk(getUrl())).setPluginAudience(
          { pluginId, audience },
        );
        if (outputJson(opts, { pluginId, audience, ...result })) return;
        console.log(
          audience === "owner"
            ? `Only you can use ${pluginId} now.`
            : `Everyone here can use ${pluginId} now, for what its author allows.`,
        );
      }),
    );
}
