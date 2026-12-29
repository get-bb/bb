import { expect, it } from "vitest";
import { Preferences, System } from "../index.js";
import { cancellable, proveCalls, startWith } from "./core-calls.js";

it("reads and changes bb itself", async () => {
  await proveCalls([System], {
    others({ system }) {
      const { machineEnvironment, settings, updates } = system;
      const general = { terminalCopyOnSelect: true, confirmDesktopQuit: true };
      const variable = { name: "COLOR", value: "blue", note: null };
      const masked = { variables: [{ ...variable, value: null }] };
      const event = { event: "opened" } as never;
      return [
        ["system.config", [cancellable()], () => system.config()],
        [
          "system.version",
          [cancellable({ force: true })],
          () => system.version({ force: true }),
        ],
        ["system.attention", [cancellable()], () => system.attention()],
        [
          "guide.render",
          [{ chapter: "threads" }],
          () => system.guide("threads"),
        ],
        [
          "system.experimental_recordTelemetryEvent",
          [event, undefined],
          () => system.recordTelemetryEvent(event),
        ],
        [
          "status.get",
          [{ threadId: "t" }],
          () => system.status({ threadId: "t" }),
        ],
        ["system.quitStatus", [], () => system.quitStatus()],
        [
          "system.updateGeneralSettings",
          [general],
          () => settings.updateGeneral(general as never),
        ],
        [
          "system.updateKeyboardSettings",
          [[]],
          () => settings.replaceKeyboard([]),
        ],
        [
          "system.updateExperiments",
          [{ sidebarPagination: false }],
          () => settings.updateExperiments({ sidebarPagination: false }),
        ],
        ["system.reloadConfig", [], () => settings.reload()],
        ["system.machineEnvironment", [], () => machineEnvironment.list()],
        [
          "system.setMachineEnvironmentVariable",
          [variable],
          () => machineEnvironment.set(variable),
        ],
        [
          "system.replaceMachineEnvironment",
          [masked],
          () => machineEnvironment.replace(masked),
        ],
        [
          "system.deleteMachineEnvironmentVariable",
          [{ name: "COLOR" }],
          () => machineEnvironment.delete({ name: "COLOR" }),
        ],
        [
          "system.appUpdate",
          [cancellable({ force: true })],
          () => updates.status({ force: true }),
        ],
        [
          "system.applyAppUpdate",
          [{ confirmInterruptingThreads: false }],
          () => updates.apply({ confirmInterruptingThreads: false }),
        ],
        [
          "system.acknowledgeAppUpdate",
          [{ id: "update" }],
          () => updates.acknowledge({ id: "update" }),
        ],
        ["system.experimental_scheduleAppUpdate", [], () => updates.schedule()],
        [
          "system.experimental_cancelScheduledAppUpdate",
          [],
          () => updates.cancel(),
        ],
        [
          "system.experimental_setAppUpdateAuto",
          [{ enabled: false }],
          () => updates.setAuto({ enabled: false }),
        ],
      ];
    },
  });
});

it("installs bb's command, skills and mobile app", async () => {
  await proveCalls([System], {
    others({ system: { cli, mobile } }) {
      const targets = { hostIds: ["h"] };
      return [
        ["system.experimental_cliCommand", [cancellable()], () => cli.status()],
        ["system.experimental_installCliCommand", [], () => cli.install()],
        ["system.experimental_removeCliCommand", [], () => cli.remove()],
        [
          "system.cliSkillsStatus",
          [cancellable(targets)],
          () => cli.skillsStatus(targets),
        ],
        [
          "system.installCliSkills",
          [targets],
          () => cli.installSkills(targets),
        ],
        ["system.mobileAppDownloads", [], () => mobile.downloads()],
        ["system.mobileAppReleases", [], () => mobile.releases()],
      ];
    },
  });
});

it("ends a read when the caller gives up, and passes a refusal on", async () => {
  const { ctx, sdk } = await startWith([System]);
  sdk.stub("system.version", async () => ({ version: "demo" }));
  sdk.stub("system.deleteMachineEnvironmentVariable", async () => {
    throw new Error("refused");
  });
  const caller = new AbortController();
  const read = () => ctx.system.version({ signal: caller.signal });
  await read();
  caller.abort();
  expect(sdk.calls[0]!.args[0]).toMatchObject({ signal: { aborted: true } });
  await expect(read()).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    ctx.system.machineEnvironment.delete({ name: "COLOR" }),
  ).rejects.toThrow("refused");
  expect(sdk.calls).toHaveLength(2);
});

it("saves UI preferences with their revision, and does not retry a conflict", async () => {
  const key = "sidebar.sectionOrder" as const;
  const edit = { key, value: ["project"], expectedRevision: 1 };
  await proveCalls([Preferences], {
    others: ({ preferences }) => [
      ["system.uiPreferences.list", [cancellable()], () => preferences.list()],
      ["system.uiPreferences.set", [edit], () => preferences.set(edit)],
      [
        "system.uiPreferences.reset",
        [{ key }],
        () => preferences.reset({ key }),
      ],
    ],
  });
  const { ctx, sdk } = await startWith([Preferences]);
  sdk.stub("system.uiPreferences.set", async () => {
    throw new Error("conflict");
  });
  await expect(ctx.preferences.set(edit)).rejects.toThrow("conflict");
  expect(sdk.calls).toHaveLength(1);
});
