import { expect, it } from "vitest";
import type { MachineHostClient } from "./machine-tools.js";
import { createMachines } from "./machines.js";
import { createSkillTool } from "./skill-tool.js";

it("looks for a skill's files on lasting machines first and never on another thread's sandbox", async () => {
  const asked: string[] = [];
  const sandbox = (id: string, ownerThreadId: string) => ({
    id,
    name: id,
    status: "connected",
    maxPermissionMode: "full" as const,
    type: "ephemeral" as const,
    ownerThreadId,
  });
  const { tool } = createSkillTool({
    enabled: () => true,
    skills: () => ({
      list: async () => ({
        skills: [
          {
            id: "skill_1",
            name: "notes",
            description: null,
            scope: "bb-user",
            pluginId: null,
            filePath: "/skills/notes/SKILL.md",
          },
        ],
      }),
      getContent: async () => ({ content: "how to" }),
      listFiles: async () => ({ files: [], truncated: false }),
    }),
    threadOf: async () => "thr_1",
    projectOf: async () => "proj_1",
    machines: createMachines(async () => [
      sandbox("other", "thr_2"),
      sandbox("mine", "thr_1"),
      {
        id: "bee",
        name: "bee",
        status: "connected",
        maxPermissionMode: "full",
      },
    ]),
    client: {
      read: async (machineId: string) => {
        asked.push(machineId);
        return machineId === "mine"
          ? { status: "read", content: "how to", truncated: false }
          : { status: "failed", error: "missing" };
      },
    } as unknown as MachineHostClient,
  });
  const result = (await tool.execute(
    {} as never,
    { conversationId: "conversation_1" } as never,
    {} as never,
  )) as { structuredOutput?: unknown };
  expect(asked).toEqual(["bee", "mine"]);
  expect(result.structuredOutput).toMatchObject({
    skills: [{ where: { machine: "mine", path: "/skills/notes" } }],
  });
});
