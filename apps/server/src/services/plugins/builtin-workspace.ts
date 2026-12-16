import { describeService } from "@get-bb/plugin";
import {
  Environments,
  Files,
  fileInput,
  fileContent,
} from "@get-bb/plugin/workspace";
import { Providers, modelCatalog, modelQuery } from "@get-bb/plugin/providers";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ServiceCaller } from "@bb/plugin-runtime";
import * as v from "valibot";
import { builtinTerminals } from "./builtin-terminals.js";
import { builtinSkills } from "./builtin-skills.js";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

type Workspace = Pick<
  PluginBbSdk,
  "environments" | "files" | "providers" | "skills" | "terminals"
>;
const id = v.pipe(v.string(), v.nonEmpty());
const fileTarget = v.strictTuple([id, fileInput]);
const modelTarget = v.strictTuple([id, modelQuery]);

export function builtinWorkspace(
  forPlugin: (id: string) => Workspace | undefined,
) {
  function operations(caller: ServiceCaller) {
    caller.signal.throwIfAborted();
    if (!caller.committed || "userId" in caller)
      throw Error("Workspace operations require an active plugin");
    const sdk = forPlugin(caller.pluginId);
    if (!sdk) throw Error("Missing installed workspace caller");
    return sdk;
  }
  const location = Environments.members.location;
  const list = Providers.members.list;
  return [
    builtinTerminals((caller) => operations(caller).terminals),
    ...builtinSkills((caller) => operations(caller).skills),
    builtinSource(describeService(Environments), {
      async location(caller, ...args) {
        const [environmentId] = v.parse(v.strictTuple([location.id]), args);
        const env = await operations(caller).environments.get({
          environmentId,
          signal: caller.signal,
        });
        return v.parse(location.output, env);
      },
    }),
    builtinSource(describeService(Files), {
      async read(caller, ...args) {
        const [hostId, input] = v.parse(fileTarget, args);
        const file = await operations(caller).files.read({
          hostId,
          ...input,
          signal: caller.signal,
        });
        return v.parse(fileContent, file);
      },
    }),
    builtinSource(describeService(Providers), {
      async list(caller, ...args) {
        const [environmentId] = v.parse(v.strictTuple([list.id]), args);
        const rows = await operations(caller).providers.list({
          environmentId,
          signal: caller.signal,
        });
        return v.parse(list.output, rows);
      },
      async models(caller, ...args) {
        const signal = takeReadSignal(caller, args, 2);
        const [providerId, input] = v.parse(modelTarget, args);
        const catalog = await operations(caller).providers.models({
          providerId,
          ...input,
          signal,
        });
        signal.throwIfAborted();
        return v.parse(modelCatalog, catalog);
      },
    }),
  ];
}
