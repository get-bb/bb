import { describeService } from "@get-bb/plugin";
import {
  Skills,
  SkillRegistry,
  skillQueries as skills,
  registryQueries as registry,
} from "@get-bb/plugin/skills";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ServiceCaller } from "@bb/plugin-runtime";
import * as v from "valibot";
import { builtinSource } from "./builtin-service-sources.js";

type Api = PluginBbSdk["skills"];

export function builtinSkills(operations: (caller: ServiceCaller) => Api) {
  function read<I extends v.GenericSchema, O extends v.GenericSchema>(
    query: { args: I & { items: readonly unknown[] }; output: O },
    call: (
      api: Api,
      args: v.InferOutput<I>,
      signal: AbortSignal,
    ) => Promise<v.InferInput<O>>,
  ) {
    return async (caller: ServiceCaller, ...args: unknown[]) => {
      const request =
        args.length === query.args.items.length + 1 ? args.pop() : undefined;
      if (request !== undefined && !(request instanceof AbortSignal))
        throw Error("Expected an optional abort signal");
      const input = v.parse(query.args, args);
      const signal = request
        ? AbortSignal.any([caller.signal, request])
        : caller.signal;
      signal.throwIfAborted();
      const result = await call(operations(caller), input, signal);
      signal.throwIfAborted();
      return v.parse(query.output, result);
    };
  }
  return [
    builtinSource(describeService(Skills), {
      list: read(skills.list, (api, [projectId, input], signal) =>
        api.list({ projectId, ...input, signal }),
      ),
      files: read(skills.files, (api, [skillId, input], signal) =>
        api.listFiles({ skillId, ...input, signal }),
      ),
      read: read(skills.read, (api, [skillId, input], signal) =>
        api.getContent({ skillId, ...input, signal }),
      ),
      async update(caller, ...args) {
        const [skillId, input] = v.parse(skills.update.args, args);
        return v.parse(
          skills.update.output,
          await operations(caller).update({ skillId, ...input }),
        );
      },
      async remove(caller, ...args) {
        const [skillId, input] = v.parse(skills.remove.args, args);
        return v.parse(
          skills.remove.output,
          await operations(caller).remove({ skillId, ...input }),
        );
      },
    }),
    builtinSource(describeService(SkillRegistry), {
      search: read(registry.search, (api, [input], signal) =>
        api.registry.search({ ...input, signal }),
      ),
      get: read(registry.get, (api, [registrySkillId], signal) =>
        api.registry.get({ registrySkillId, signal }),
      ),
      entries: read(registry.entries, (api, [registrySkillIds], signal) =>
        api.registry.entries({ registrySkillIds, signal }),
      ),
      detail: read(registry.detail, (api, [skillId, input], signal) =>
        api.registry.detail({ skillId, ...input, signal }),
      ),
      repositoryStars: read(registry.repositoryStars, (api, [source], signal) =>
        api.registry.repositoryStars({ source, signal }),
      ),
      async install(caller, ...args) {
        const [registrySkillId] = v.parse(registry.install.args, args);
        return v.parse(
          registry.install.output,
          await operations(caller).registry.install({ registrySkillId }),
        );
      },
    }),
  ];
}
