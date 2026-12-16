import { z } from "zod";
import {
  systemCliCommandStatusSchema,
  systemCliSkillsStatusResponseSchema,
  systemInstallCliSkillsRequestSchema,
  systemInstallCliSkillsResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  CliChecks,
  CliCommand,
  CliSkills,
  type CommandInfo,
  type MachineSkill,
  type SkillResult,
} from "@get-bb/plugin/cli-maintenance";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const empty = z.tuple([]);
const hosts = z.tuple([
  z
    .array(
      z
        .string()
        .min(1)
        .refine((value) => !value.includes(",")),
    )
    .optional(),
]);
const targets = z.tuple([systemInstallCliSkillsRequestSchema.shape.hostIds]);
const command: z.ZodType<CommandInfo> = systemCliCommandStatusSchema;
const skills: z.ZodType<{ machines: MachineSkill[] }> =
  systemCliSkillsStatusResponseSchema;
const receipt: z.ZodType<{ results: SkillResult[] }> =
  systemInstallCliSkillsResponseSchema;
type Api = PluginBbSdk["system"];
export function builtinCliMaintenance(api: (caller: ServiceCaller) => Api) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(CliChecks), {
      command: read(
        empty,
        (sdk, _, signal) => sdk.experimental_cliCommand({ signal }),
        command,
      ),
      skills: read(
        hosts,
        (sdk, [hostIds], signal) => sdk.cliSkillsStatus({ hostIds, signal }),
        skills,
      ),
    }),
    builtinSource(describeService(CliCommand), {
      async install(caller, ...args) {
        empty.parse(args);
        return command.parse(
          await api(caller).experimental_installCliCommand(),
        );
      },
      async remove(caller, ...args) {
        empty.parse(args);
        return command.parse(await api(caller).experimental_removeCliCommand());
      },
    }),
    builtinSource(describeService(CliSkills), {
      async install(caller, ...args) {
        const [hostIds] = targets.parse(args);
        return receipt.parse(await api(caller).installCliSkills({ hostIds }));
      },
    }),
  ];
}
