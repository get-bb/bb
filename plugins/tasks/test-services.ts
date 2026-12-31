import { definePlugin } from "@get-bb/plugin/server";
import {
  startPlugin,
  type createFakePluginHost,
} from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import {
  PullRequestStatus,
  type EnvironmentPullRequest,
} from "bb-plugin-bb--github-pr-status/contract";
import { optional, required, type TasksServices } from "./services";
import { taskChangedTags } from "./shared/tags";

export async function withServices(
  bb: ReturnType<typeof createFakePluginHost>["bb"],
  apply: (services: TasksServices) => void = () => {},
): Promise<TasksServices> {
  let services!: TasksServices;
  await startPlugin(
    definePlugin({
      inject: required,
      optional,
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

export type PullRequestLookup = EnvironmentPullRequest;

export function fakePullRequests(
  lookup: (
    environmentId: string,
  ) => PullRequestLookup | Promise<PullRequestLookup>,
) {
  const keys: string[][] = [];
  return {
    keys,
    service: fakeService(PullRequestStatus, {
      async pullRequests(input) {
        keys.push([...input.keys].sort());
        return Object.fromEntries(
          await Promise.all(
            input.keys.map(async (key) => [key, await lookup(key)] as const),
          ),
        );
      },
    }),
  };
}
