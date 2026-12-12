import { expect, it } from "vitest";
import { agents, definePlugin, testFactory, type Agents } from "../../next.js";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "../index.js";

it("uses the owner registration, permits partial selections and rejects stale registration", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "guide",
    agentSkillIds: ["notes"],
  });
  let area: Agents | undefined;
  await testFactory(
    definePlugin({
      inject: { agent: agents },
      apply(ctx) {
        expect(ctx).not.toHaveProperty("agents");
        expect(ctx).not.toHaveProperty("legacy");
        area = ctx.agent;
        ctx.agent.configure(({ environment }) =>
          environment ? { skills: ["notes"] } : {},
        );
        ctx.agent.instructions(({ projectId }) => projectId);
      },
    }),
  )(bb);
  if (!area) throw new Error("Missing service");
  expect(() => bb.agents.configure(() => ({ tools: [], skills: [] }))).toThrow(
    "already registered",
  );
  expect(() => bb.agents.contributeInstructions(() => null)).toThrow(
    "already registered",
  );
  expect(
    harness.registrations.instructionProvider?.({
      threadId: "t",
      projectId: "p",
    }),
  ).toBe("p");
  const session = makePluginAgentConfigurationContext();
  expect(
    harness.registrations.agentConfigurationProvider?.({
      ...session,
      pluginMetadata: {},
      environment: null,
    }),
  ).toMatchObject({ tools: [], skills: [] });
  await harness.dispose();
  expect(() => area?.configure(() => ({}))).toThrow();
});
