import { definePlugin } from "@get-bb/plugin/server";
import { startPlugin, type createFakePluginHost } from "@get-bb/plugin/testing";
import { required, type TasksServices } from "./services";
import { taskChangedTags } from "./shared/tags";

export async function withServices(
  bb: ReturnType<typeof createFakePluginHost>["bb"],
  apply: (services: TasksServices) => void = () => {},
): Promise<TasksServices> {
  let services!: TasksServices;
  await startPlugin(
    definePlugin({
      inject: required,
      apply(ctx) {
        services = {
          ...ctx,
          refresh: (tags) => bb.rpc.experimental_invalidate([...tags]),
          changed: (tasks, alsoRefresh = []) =>
            services.refresh([
              ...tasks.flatMap(taskChangedTags),
              ...alsoRefresh,
            ]),
        };
        apply(services);
      },
    }),
    { bb },
  );
  return services;
}

export function envelopeTags(
  member: object,
  input: unknown,
  output: unknown,
): readonly string[] {
  const { tags } = member as {
    tags?: (value: { input: unknown; output: unknown }) => readonly string[];
  };
  return tags?.({ input, output }) ?? [];
}

export function refreshedTags({
  experimental_rpcInvalidations: calls,
}: ReturnType<typeof createFakePluginHost>["harness"]): (string[] | null)[] {
  return calls
    .map(
      (tags) => tags && [...new Set(tags)].filter((tag) => !/^svc\./.test(tag)),
    )
    .filter((tags) => tags === null || tags.length > 0);
}
