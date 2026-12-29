import {
  defineTool,
  type ConversationId,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { arr, nullable, obj, opt, str } from "@earendil-works/pi-schema";
import { PROJECT_SKILLS_PATH, SKILL_FILE } from "./host-skills.js";
import type { MachineHostClient } from "./machine-tools.js";
import type { Machine, Machines } from "./machines.js";
import type { AgentTool } from "./tools.js";
import { DEFAULT_TOOL_PRESENTER } from "./translate.js";

export const SKILL_TOOL_NAME = "skill";
const CALL_TIMEOUT_MS = 20_000;
export const INSTRUCTIONS_ONLY = "instructions only";

export interface ListedSkill {
  id: string;
  name: string;
  description: string | null;
  scope: string;
  pluginId: string | null;
  filePath: string;
}

export interface SkillWorkspace {
  projectId: string;
  environmentId: string | null;
}

export interface SkillSource {
  list(
    args: SkillWorkspace & { signal?: AbortSignal },
  ): Promise<{ skills: ListedSkill[] }>;
  getContent(
    skillId: string,
    options: SkillWorkspace & {
      path: string;
      signal?: AbortSignal;
    },
  ): Promise<{ content: string }>;
  listFiles(
    skillId: string,
    options: SkillWorkspace & { signal?: AbortSignal },
  ): Promise<{ files: string[]; truncated: boolean }>;
}

export interface SkillToolArgs {
  enabled: () => boolean;
  skills: () => SkillSource;
  threadOf: (conversationId: ConversationId) => Promise<string | undefined>;
  projectOf: (conversationId: ConversationId) => Promise<string | undefined>;
  machines: Machines;
  client: MachineHostClient;
}

export type SkillPlace = {
  machine: string;
  path: string;
};

export type SkillEntry = {
  name: string;
  description: string;
  source: string;
  where: SkillPlace | null;
};

type Found = SkillEntry & {
  read(file: string, signal: AbortSignal | undefined): Promise<string>;
  files(signal: AbortSignal | undefined): Promise<string[]>;
};

function directoryOf(filePath: string): string {
  const cut = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return cut <= 0 ? filePath : filePath.slice(0, cut);
}

function sourceOf(skill: ListedSkill): string {
  switch (skill.scope) {
    case "plugin":
      return `plugin ${skill.pluginId ?? "unknown"}`;
    case "bb-user":
      return "user";
    case "bb-builtin":
      return "bb";
    case "bb-project":
    case "shared-project":
    case "provider-project":
      return "project";
    default:
      return "user, on a machine";
  }
}

function whereText(where: SkillPlace | null): string {
  return where === null ? INSTRUCTIONS_ONLY : `${where.machine}:${where.path}`;
}

function failed(message: string): ToolExecutionResult {
  return { output: [{ type: "text", text: message }], isError: true };
}

function safeFile(file: string): string | null {
  const parts = file.split("/");
  return file.length === 0 ||
    file.startsWith("/") ||
    file.includes("\\") ||
    parts.some((part) => part === ".." || part === "." || part.length === 0)
    ? null
    : file;
}

export function createSkillTool(args: SkillToolArgs): AgentTool {
  async function readOn(
    machine: Machine,
    path: string,
    signal: AbortSignal | undefined,
  ): Promise<string | null> {
    try {
      const result = await args.client.read(
        machine.id,
        { path },
        { signal, timeoutMs: CALL_TIMEOUT_MS },
      );
      return result.status === "read" && !result.truncated
        ? result.content
        : null;
    } catch {
      return null;
    }
  }

  async function fromServer(
    workspace: SkillWorkspace,
    threadId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Found[]> {
    const source = args.skills();
    const { skills } = await source.list({ ...workspace, signal });
    const online = (await args.machines.listFor(threadId)).shown
      .filter((machine) => machine.online)
      .sort((left, right) => Number(left.sandbox) - Number(right.sandbox));
    const roots = new Map<string, Promise<Machine | null>>();
    const holderOf = (skill: ListedSkill): Promise<Machine | null> => {
      const root = directoryOf(directoryOf(skill.filePath));
      let holder = roots.get(root);
      if (holder === undefined) {
        holder = (async () => {
          if (online.length === 0) {
            return null;
          }
          const { content } = await source.getContent(skill.id, {
            ...workspace,
            path: SKILL_FILE,
            signal,
          });
          for (const machine of online) {
            if ((await readOn(machine, skill.filePath, signal)) === content) {
              return machine;
            }
          }
          return null;
        })().catch(() => null);
        roots.set(root, holder);
      }
      return holder;
    };
    return Promise.all(
      skills.map(async (skill): Promise<Found> => {
        const holder = await holderOf(skill);
        return {
          name: skill.name,
          description: skill.description ?? "",
          source: sourceOf(skill),
          where:
            holder === null
              ? null
              : { machine: holder.name, path: directoryOf(skill.filePath) },
          read: async (file, inner) =>
            (
              await source.getContent(skill.id, {
                ...workspace,
                path: file,
                signal: inner,
              })
            ).content,
          files: async (inner) =>
            (
              await source.listFiles(skill.id, {
                ...workspace,
                signal: inner,
              })
            ).files,
        };
      }),
    );
  }

  async function fromDirectory(
    machineName: string,
    directory: string,
    threadId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<Found[]> {
    const machine = await args.machines.resolve(machineName, threadId);
    const listed = await args.client.projectSkills(
      machine.id,
      { directory },
      { signal, timeoutMs: CALL_TIMEOUT_MS },
    );
    return listed.skills.map((skill): Found => ({
      name: skill.name,
      description: skill.description,
      source: "project",
      where: { machine: machine.name, path: skill.path },
      read: async (file, inner) => {
        const result = await args.client.read(
          machine.id,
          { path: `${skill.path}/${file}` },
          { signal: inner, timeoutMs: CALL_TIMEOUT_MS },
        );
        if (result.status === "failed") {
          throw new Error(result.error);
        }
        if (result.status === "picture") {
          throw new Error(
            `${file} is a picture (${result.mimeType}); look at it on ${machine.name} with the read tool`,
          );
        }
        return result.truncated
          ? `${result.content}\n… (cut: the file is ${result.bytes} bytes; read the rest on ${machine.name} with the read tool, from offset ${result.content.length})`
          : result.content;
      },
      files: () => Promise.resolve(skill.files),
    }));
  }

  const parameters = obj({
    name: opt(str()),
    file: opt(str()),
    machine: opt(str()),
    directory: opt(str()),
  });
  const place = nullable(obj({ machine: str(), path: str() }));
  const tool = defineTool<typeof parameters>({
    name: SKILL_TOOL_NAME,
    description: `List skills, or read one. A skill is a set of instructions for one kind of task: read it before doing that task. With no arguments it lists every skill with its source and where its files are: a machine and a path, or "${INSTRUCTIONS_ONLY}" when its files are on no machine you can reach, in which case only its text can be read, here. With name it returns the text of that skill (its ${SKILL_FILE}) and the names of its other files; with name and file it returns that file. A project's own skills live in ${PROJECT_SKILLS_PATH} of its checkout: pass machine and directory (the checkout's path there) to include them.`,
    parameters,
    replay: "safe",
    structuredOutputSchema: obj({
      skills: opt(
        arr(
          obj({
            name: str(),
            description: str(),
            source: str(),
            where: place,
          }),
        ),
      ),
      name: opt(str()),
      source: opt(str()),
      where: opt(place),
      file: opt(str()),
      content: opt(str()),
      files: opt(arr(str())),
    }),
    execute: async (input, api, context): Promise<ToolExecutionResult> => {
      if (!args.enabled())
        return failed(
          "Skills are off in this bb: its Skills plugin is turned off.",
        );
      const signal = context.abortSignal;
      if ((input.machine === undefined) !== (input.directory === undefined)) {
        return failed(
          "Give machine and directory together: the machine that has the project's checkout, and the checkout's path there.",
        );
      }
      const threadId = await args.threadOf(api.conversationId);
      const notes: string[] = [];
      const found: Found[] = [];
      try {
        if (input.machine !== undefined && input.directory !== undefined) {
          found.push(
            ...(await fromDirectory(
              input.machine,
              input.directory,
              threadId,
              signal,
            )),
          );
        }
      } catch (error) {
        if (signal?.aborted === true) {
          throw error;
        }
        return failed(error instanceof Error ? error.message : String(error));
      }
      const projectId = await args.projectOf(api.conversationId);
      if (projectId === undefined) {
        notes.push(
          "This thread's project is not known, so only the directory's skills are listed.",
        );
      } else {
        try {
          found.push(
            ...(await fromServer(
              { projectId, environmentId: null },
              threadId,
              signal,
            )),
          );
        } catch (error) {
          if (signal?.aborted === true) {
            throw error;
          }
          notes.push(
            `The skills bb keeps could not be listed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      const entries = found.map(
        ({ name, description, source, where }): SkillEntry => ({
          name,
          description,
          source,
          where,
        }),
      );
      if (input.name === undefined) {
        const lines = entries.map(
          (entry) =>
            `- ${entry.name} (${entry.source}; files: ${whereText(entry.where)})${entry.description.length === 0 ? "" : `: ${entry.description}`}`,
        );
        return {
          output: [
            {
              type: "text",
              text: [
                entries.length === 0
                  ? "There are no skills."
                  : `${entries.length} skills. Read one with { name }.`,
                ...lines,
                ...notes,
                ...(input.machine === undefined
                  ? [
                      `A project's own skills are not in this list: pass machine and directory to look in a checkout's ${PROJECT_SKILLS_PATH}.`,
                    ]
                  : []),
              ].join("\n"),
            },
          ],
          structuredOutput: { skills: entries },
        };
      }
      const wanted = input.name.trim().toLowerCase();
      const skill = found.find((entry) => entry.name.toLowerCase() === wanted);
      if (skill === undefined) {
        return failed(
          [
            `There is no skill "${input.name}". ${entries.length === 0 ? "There are no skills." : `The skills are: ${entries.map((entry) => entry.name).join(", ")}.`}`,
            ...notes,
          ].join("\n"),
        );
      }
      const file = safeFile(input.file ?? SKILL_FILE);
      if (file === null) {
        return failed(
          `"${input.file}" is not a file of a skill: give a path inside the skill, such as references/notes.md.`,
        );
      }
      try {
        const content = await skill.read(file, signal);
        const files = file === SKILL_FILE ? await skill.files(signal) : [];
        const header = [
          `Skill ${skill.name} (${skill.source}), ${file}.`,
          skill.where === null
            ? `Its files are on no machine you can reach (${INSTRUCTIONS_ONLY}): read another of them with { name: "${skill.name}", file }, and do not expect its scripts to be runnable.`
            : `Its files are on ${skill.where.machine} in ${skill.where.path}.`,
          ...(files.length > 1
            ? [
                `Its other files: ${files.filter((entry) => entry !== SKILL_FILE).join(", ")}.`,
              ]
            : []),
        ];
        return {
          output: [
            { type: "text", text: `${header.join("\n")}\n\n${content}` },
          ],
          structuredOutput: {
            name: skill.name,
            source: skill.source,
            where: skill.where,
            file,
            content,
            files,
          },
        };
      } catch (error) {
        if (signal?.aborted === true) {
          throw error;
        }
        return failed(
          `${file} of the skill "${skill.name}" could not be read: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  });
  return {
    tool: tool as ToolRegistration,
    presenter: DEFAULT_TOOL_PRESENTER,
  };
}
