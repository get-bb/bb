import type { AiHost } from "@bb/ai-services-plugin";
import { getAiServiceSelections, setAiServiceSelection } from "@bb/db";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";

export type AiDeps = Pick<
  LoggedWorkSessionDeps,
  "aiServices" | "db" | "logger"
> & {
  config: Pick<LoggedWorkSessionDeps["config"], "isDevelopment">;
  hub: Pick<LoggedWorkSessionDeps["hub"], "notifySystem">;
};

export function aiHost({
  aiServices,
  db,
  logger,
  config,
  hub,
}: AiDeps): AiHost {
  return {
    models: {
      get: aiServices.get,
      list: aiServices.list,
      status: aiServices.status,
      peekStatus: aiServices.peekStatus,
      lifetime(model) {
        const registration = aiServices.get({
          pluginId: model.pluginId,
          serviceId: model.id,
        });
        return registration === model
          ? aiServices.lifetime(registration)
          : undefined;
      },
    },
    selections: () => getAiServiceSelections(db),
    save(task, selection) {
      setAiServiceSelection(db, task, selection);
      hub.notifySystem(["config-changed"]);
    },
    invalid: (message) => new ApiError(400, "invalid_request", message),
    logger: {
      warn: (fields, message) => logger.warn(fields, message),
      info: (fields, message) => logger.info(fields, message),
    },
    errorFields: (error) => runtimeErrorLogFields(config, error),
  };
}
