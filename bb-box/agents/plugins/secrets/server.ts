import {
  definePlugin,
  deny,
  doc,
  fail,
  type ServerApi,
  threadHost,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import {
  MAX_SECRET_CHARS,
  type PendingRequest,
  SECRET_NAME,
  type SecretField,
} from "@bb-box/agents-protocol";
import { machines } from "../machines/contract.ts";
import { DECLINE, type SecretRequestData, secrets } from "./contract.ts";
import { DotenvError, reconcileDotenv } from "./dotenv.ts";

const TOOL = "request_secret";
const DEFAULT_PATH = ".env";
const MAX_FIELDS = 12;
const MAX_PENDING = 5;
/** Ids of requests that are no longer open, kept to say "already answered" and not "no such". */
const MAX_CLOSED = 50;

/** A request as it is kept: names and where they go. A value is never part of it. */
type StoredRequest = {
  purpose: string | null;
  fields: SecretField[];
  /**
   * The machine the file is on: its id, which it is found by when the request is answered
   * (absent in one asked before ids were kept), and its name, for showing.
   */
  machineId?: string;
  machine: string;
  file: string;
  /** Whether the machine has real programs, `chmod` among them. */
  chmod: boolean;
  createdAt: number;
};

const RequestsDoc = doc<{
  requests: Record<string, StoredRequest>;
  closed: string[];
}>("secrets.requests", () => ({ requests: {}, closed: [] }));

/** What the row of an answered request is drawn from. Names only. */
type Answered = {
  names: string[];
  file: string;
  machine: string;
  saved: boolean;
  by: string;
  /** The names that were also kept in the answerer's stored credentials. */
  kept?: string[];
  /** The request this answers, so that a client shows one thing asked and then answered. */
  requestId: string;
};

const own = <T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** One line of at most `max` characters, or null when there is nothing to say. */
const line = (value: unknown, max: number): string | null => {
  const text =
    typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text === ""
    ? null
    : text.length > max
      ? `${text.slice(0, max - 1)}…`
      : text;
};

/** A path as one word of a shell command. */
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });
const refuse = (text: string) => ({ ...reply(text), isError: true });

/**
 * `path` as an absolute path on a machine: against `cwd` when it is relative, with `~` as the
 * machine's home. Null when it is not a path to a file inside that home: what a person types
 * into a form is only ever written under the folder the machine gives its work.
 */
export function resolveInHome(
  path: string,
  cwd: string,
  home: string,
): string | null {
  if (path.includes("\0") || !home.startsWith("/")) return null;
  const from =
    path === "~" || path.startsWith("~/")
      ? `${home}/${path.slice(2)}`
      : path.startsWith("/")
        ? path
        : `${cwd.startsWith("/") ? cwd : home}/${path}`;
  const parts: string[] = [];
  for (const part of from.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  const absolute = `/${parts.join("/")}`;
  const root = home.replace(/\/+$/, "");
  return absolute.startsWith(`${root}/`) && !path.endsWith("/")
    ? absolute
    : null;
}

/**
 * The agent asks for a secret (an API key, a password, a token) and a person types it into a
 * form. What is typed is written to a dotenv file on the machine the thread works on without
 * passing through the conversation: the agent is told which names were saved and nothing else.
 *
 * A value is in this plugin's hands only for the length of the answering call. It is not kept in
 * a document, not logged, and not put into any message, row or error.
 */
export const secretsPlugin = definePlugin({
  manifest: {
    id: "secrets",
    name: "Secrets",
    description:
      "The agent asks for an API key or a password, which is typed into a form and never into the chat.",
    core: true,
  },
  contracts: [secrets],
  server(bb: ServerApi) {
    bb.add(timeline.row, {
      kind: "secrets.answered",
      render(data) {
        const { names, file, machine, saved, by, kept } = data as Answered;
        return saved
          ? {
              title: `${by} gave: ${names.join(", ")}`,
              detail: `Saved to ${file} on ${machine}${(kept ?? []).length > 0 ? ", and kept in their stored credentials" : ""}`,
              status: "done" as const,
            }
          : {
              title: `${by} did not give: ${names.join(", ")}`,
              status: "error" as const,
            };
      },
    });

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const threadId = thread.id;
    const requests = thread.doc(RequestsDoc);

    const pending = async (): Promise<PendingRequest[]> =>
      Object.entries((await requests.get()).requests)
        .map(([id, request]): PendingRequest => {
          const data: SecretRequestData = {
            fields: request.fields.map(({ name, description }) => ({
              name,
              description,
            })),
            file: request.file,
            machine: request.machine,
            purpose: request.purpose,
            keep: bb.pick(secrets.keeper) !== null,
          };
          return {
            id,
            plugin: "secrets",
            kind: "secret",
            title: `The agent asks for ${request.fields.map((field) => field.name).join(", ")}`,
            detail: `${request.purpose === null ? "" : `${request.purpose} `}What you type is saved to ${request.file} on ${request.machine} and is not shown to the agent or kept in the conversation.`,
            data,
            actions: [{ id: DECLINE, label: "Don't give it" }],
            answer: secrets.answer.name,
            createdAt: request.createdAt,
          };
        })
        .sort((a, b) => a.createdAt - b.createdAt);

    bb.add(threadHost.requests, {
      id: "secrets",
      list: pending,
      watch: async (listener) =>
        (await requests.watch?.(listener)) ?? (() => {}),
    });

    /** Mark a request answered. False when someone else already had. */
    const settle = (requestId: string) =>
      requests.update((state) => {
        if (own(state.requests, requestId) === undefined) return false;
        delete state.requests[requestId];
        state.closed = [...(state.closed ?? []), requestId].slice(-MAX_CLOSED);
        return true;
      });

    /**
     * Save what a person typed and tell the agent which names were saved, in the thread it asked
     * from. Only the thread's creator answers (the gateway holds the call to them), and the agent
     * is told who did. The request is taken before anything is written, so that of two answers
     * (two tabs, say) one wins whole. Every refusal here names a field or a file and never
     * repeats a value.
     */
    bb.implement(
      secrets.answer,
      async ({ requestId, action, values, keep }, { caller }) => {
        // The agent does not answer what it asked, least of all this.
        if (caller.door === "agent" || caller.user === null) {
          deny("Only a person can give a secret.");
        }
        const by = caller.user;
        const state = await requests.get();
        const request = own(state.requests, requestId);
        if (request === undefined) {
          if ((state.closed ?? []).includes(requestId)) {
            fail("conflict", "That request is no longer open.");
          }
          fail("not_found", "There is no such request in this thread.");
          throw new Error("unreachable");
        }
        const names = request.fields.map((field) => field.name);
        // The name of whoever answered, which is what the others and the agent are told.
        const name = by === null ? null : ((await bb.person(by))?.name ?? null);
        const who = name ?? "A person in this workspace";
        const { file } = request;
        let machine = request.machine;

        if (action === DECLINE) {
          if (!(await settle(requestId)))
            fail("conflict", "That request is no longer open.");
          const data: Answered = {
            names,
            file,
            machine,
            saved: false,
            by: who,
            requestId,
          };
          await thread.report({
            kind: "secrets.answered",
            data,
            note: `${who} chose not to give ${names.join(", ")}. Nothing was saved. Do not ask again: carry on without ${names.length === 1 ? "it" : "them"}, or say what cannot be done without ${names.length === 1 ? "it" : "them"}.`,
            key: requestId,
          });
          return { ok: true as const };
        }

        if (values === undefined)
          fail("invalid", "Give a value for each secret, or decline.");
        const given: Record<string, string> = {};
        for (const key of Object.keys(values ?? {})) {
          // Checked before it is said back: a key is typed by whoever calls, and may be anything.
          if (!SECRET_NAME.test(key))
            fail("invalid", "One of the names given cannot be a secret's.");
          if (!names.includes(key))
            fail("invalid", `${key} was not asked for.`);
        }
        for (const field of names) {
          const value = own(values ?? {}, field);
          if (typeof value !== "string" || value === "")
            fail("invalid", `Give a value for ${field}.`);
          if (value!.length > MAX_SECRET_CHARS || /[\r\n\0]/.test(value!)) {
            fail(
              "invalid",
              `${field} must be one line of at most ${MAX_SECRET_CHARS / 1024} KiB.`,
            );
          }
          given[field] = value!;
        }

        // Taken first: an answer that comes second finds it closed, and writes nothing.
        if (!(await settle(requestId)))
          fail("conflict", "That request is no longer open.");
        /** Taken and not saved: the agent hears so, as it would of a decline, and may ask again. */
        const unsaved = async (said: string): Promise<never> => {
          const data: Answered = {
            names,
            file,
            machine,
            saved: false,
            by: who,
            requestId,
          };
          await thread.report({
            kind: "secrets.answered",
            data,
            note: `${who} gave ${names.join(", ")}, but ${said} Nothing was saved. Ask again if ${names.length === 1 ? "it is" : "they are"} still needed.`,
            key: requestId,
          });
          return fail("unavailable", said);
        };
        // The machine is found by its id, as everything saved about a computer is.
        machine = await bb
          .call(machines.find, {
            threadId,
            computer: { id: request.machineId, name: request.machine },
          })
          .then(
            (found) => found.name,
            (error: unknown) =>
              unsaved(
                `${file} on "${request.machine}" could not be reached. ${error instanceof Error ? error.message : String(error)}`,
              ),
          );
        // An error from the machine is not passed on: only what this plugin wrote itself is said.
        const read = await bb
          .call(machines.readFile, { threadId, machine, path: file })
          .catch(() => unsaved(`${file} on ${machine} could not be read.`));
        let change: ReturnType<typeof reconcileDotenv>;
        try {
          change = reconcileDotenv(read.text ?? "", given);
        } catch (error) {
          // Its messages name a variable or the file's shape, never a value.
          return unsaved(
            error instanceof DotenvError
              ? error.message
              : `${file} could not be changed.`,
          );
        }
        await bb
          .call(machines.writeFile, {
            threadId,
            machine,
            path: file,
            text: change.content,
          })
          .catch(() => unsaved(`${file} on ${machine} could not be written.`));
        // Only its owner should read it. A shell without chmod has no other users to keep out.
        if (request.chmod) {
          await bb
            .call(machines.exec, {
              threadId,
              machine,
              command: `chmod 600 ${quote(file)}`,
            })
            .catch(() => undefined);
        }

        // Kept for next time as well, unless they said not to: so that the next sandbox has it
        // without being asked. The file above is written either way.
        const keeper =
          keep === false || by === null ? null : bb.pick(secrets.keeper);
        const kept =
          keeper === null
            ? []
            : await keeper({ by: by!, values: given }).catch(
                (error: unknown) => {
                  bb.log.warn(
                    "Secrets could not be kept in the credential store",
                    {
                      reason:
                        error instanceof Error ? error.message : String(error),
                    },
                  );
                  return [] as string[];
                },
              );

        const counts = [
          change.added.length > 0 ? `added ${change.added.join(", ")}` : "",
          change.updated.length > 0
            ? `updated ${change.updated.join(", ")}`
            : "",
          change.unchanged.length > 0
            ? `left ${change.unchanged.join(", ")} as it was`
            : "",
        ].filter(Boolean);
        const data: Answered = {
          names,
          file,
          machine,
          saved: true,
          by: who,
          requestId,
          ...(kept.length > 0 ? { kept } : {}),
        };
        await thread.report({
          kind: "secrets.answered",
          data,
          note: `${who} gave the secrets you asked for, and they were saved to ${file} on "${machine}": ${counts.join("; ")}.${kept.length > 0 ? ` ${kept.join(", ")} ${kept.length === 1 ? "was" : "were"} also kept in their stored credentials, and so ${kept.length === 1 ? "is" : "are"} in the environment of commands on a machine that started empty from now on.` : ""} The values were not shown to you. Do not read, print or copy that file: load it where it is needed, for example \`set -a; . ${quote(file)}; set +a\` before a command.`,
          key: requestId,
        });
        return { ok: true as const };
      },
    );

    // Take back what the thread asked for and was not given, when its work has been stopped.
    bb.on(threads.stop, async (input, next) => {
      const result = await next(input);
      await requests
        .update((state) => {
          const open = Object.keys(state.requests);
          for (const id of open) delete state.requests[id];
          state.closed = [...(state.closed ?? []), ...open].slice(-MAX_CLOSED);
        })
        .catch((error: unknown) =>
          bb.log.warn("Requests could not be withdrawn", { error }),
        );
      return result;
    });

    bb.agent.extend({
      tools: [
        defineTool({
          name: TOOL,
          // Described to the model only once it loads it (`load_tools`).
          deferred: true,
          description:
            "Ask the person to type secrets (API keys, passwords, tokens) into a form in the app. They are saved to a dotenv file on the machine you are working on. You are never shown the values: they do not pass through this conversation, and you are told only which names were saved. " +
            "`secrets` lists each one: `name` is the variable it is saved as, and `description` says what it is and where the person finds it. Ask for everything you know you need in one call. `purpose` is a sentence on what they are for. `path` is the file, `.env` in your current directory unless you say otherwise; one that is there keeps its other lines. " +
            "Asking returns at once and the answer reaches you later as a message: say what you asked for, do not ask again, and carry on with whatever does not need them, or stop and wait.",
          parameters: Type.Object({
            secrets: Type.Array(
              Type.Object({
                name: Type.String({
                  description:
                    "The variable to save it as, such as OPENAI_API_KEY",
                }),
                description: Type.Optional(
                  Type.String({
                    description: "What it is and where the person finds it",
                  }),
                ),
              }),
              { minItems: 1, maxItems: MAX_FIELDS },
            ),
            purpose: Type.Optional(
              Type.String({ description: "What they are for, in a sentence" }),
            ),
            path: Type.Optional(
              Type.String({
                description: `The dotenv file to save them to. Default ${DEFAULT_PATH}`,
              }),
            ),
          }),
          // Asking for the same names in the same file again is the same request.
          replay: "safe",
          execute: async (args) => {
            // There has to be someone to type it.
            const info = await thread.info();
            if (info.parentId !== null || info.createdBy === null) {
              return refuse(
                "Only a conversation with a person can ask for a secret: there has to be someone to type it. Say in your answer what you needed and could not get.",
              );
            }
            const fields: SecretField[] = [];
            for (const entry of args.secrets ?? []) {
              const name = (entry.name ?? "").trim();
              if (!SECRET_NAME.test(name)) {
                return refuse(
                  `"${name.slice(0, 100)}" cannot be a secret's name: use letters, digits and underscores, not starting with a digit, such as OPENAI_API_KEY.`,
                );
              }
              if (fields.some((field) => field.name === name)) {
                return refuse(`${name} is asked for twice.`);
              }
              fields.push({ name, description: line(entry.description, 240) });
            }
            if (fields.length === 0)
              return refuse("Say which secrets you need, in `secrets`.");
            if (fields.length > MAX_FIELDS) {
              return refuse(`Ask for at most ${MAX_FIELDS} secrets at a time.`);
            }

            let current: Awaited<
              ReturnType<typeof bb.call<typeof machines.current>>
            >;
            try {
              current = await bb.call(machines.current, { threadId });
            } catch (error) {
              return refuse(
                `There is no machine to save a secret on: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
            const { machine, home } = current;
            if (machine === null || home === null) {
              return refuse(
                "This thread is not working on a machine, so there is nowhere to save it.",
              );
            }
            if (machine.readOnly) {
              return refuse(
                `"${machine.name}" is read-only, so nothing can be saved there.`,
              );
            }
            const wanted = (args.path ?? "").trim() || DEFAULT_PATH;
            const file = resolveInHome(wanted, current.cwd ?? home, home);
            if (file === null) {
              return refuse(
                `"${wanted}" is not a file inside ${home} on "${machine.name}". Secrets are only saved under that folder.`,
              );
            }

            const names = fields.map((field) => field.name).join(", ");
            const key = (request: StoredRequest) =>
              `${request.machineId ?? request.machine}\n${request.file}\n${request.fields.map((field) => field.name).join(",")}`;
            const now = bb.now();
            // Made out here: the change below may run more than once.
            const newId = `s${crypto.randomUUID().slice(0, 8)}`;
            const stored: StoredRequest = {
              purpose: line(args.purpose, 300),
              fields,
              machineId: machine.id,
              machine: machine.name,
              file,
              chmod: machine.realPrograms,
              createdAt: now,
            };
            const outcome = await requests.update((state) => {
              const open = Object.values(state.requests);
              if (open.some((request) => key(request) === key(stored)))
                return "asked";
              if (open.length >= MAX_PENDING) return "full";
              state.requests[newId] = stored;
              return "fresh";
            });
            if (outcome === "full") {
              return refuse(
                "Too many requests for secrets are waiting for an answer in this thread. Do not ask for more until the person has answered.",
              );
            }
            return reply(
              outcome === "asked"
                ? `You have already asked for ${names}, and the person has not answered yet. Do not ask again: the answer will reach you as a message.`
                : `Asked. A form for ${names} is in front of the people in this thread, and what they type will be saved to ${file} on "${machine.name}". Their answer will reach you as a message, which may take a while: do not ask again. Tell them in a sentence what you asked for and why.`,
            );
          },
        }),
      ],
      sections: [
        section(
          "secrets",
          () =>
            `When you need a secret from a person (an API key, a password, a token), ask for it with the \`${TOOL}\` tool: they type it into a form and it is saved to a file on the machine you work on without passing through this conversation. Never ask them to paste a secret into the chat, and if they do, do not repeat it. Do not read, print or copy a file of secrets you asked for: load it where it is needed, for example \`set -a; . ./.env; set +a\` before a command.`,
        ),
      ],
    });
  },
});
