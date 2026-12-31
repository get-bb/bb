import { toast } from "sonner";
import {
  Providers,
  Threads,
  type Environments,
  type Navigate,
} from "@get-bb/plugin";
import { useObserve, useService, type AppContext } from "@get-bb/plugin/app";
import {
  type MessageActionDataInput,
  type MessageActionItemInput,
} from "@get-bb/plugin/ui";

const WORKTREE_PROVIDER_ID = "git-worktree";

export function useForkable({ threadId }: MessageActionDataInput): boolean {
  const { data: thread } = useObserve(useService(Threads).observe(threadId));
  const { data: providers } = useObserve(useService(Providers).observe());
  return (
    thread !== undefined &&
    thread.environmentId !== null &&
    thread.archivedAt === null &&
    providers !== undefined &&
    providers.some(
      (provider) =>
        provider.id === thread.providerId && provider.capabilities.supportsFork,
    )
  );
}

export async function forkToNewWorkspace(
  context: Pick<MessageActionItemInput<unknown>, "message"> &
    Pick<
      AppContext<
        readonly [typeof Environments, typeof Navigate, typeof Threads]
      >,
      "environments" | "navigate" | "threads"
    >,
): Promise<void> {
  const { environments, navigate, threads } = context;
  const source = await threads.get(context.message.threadId);
  const environmentId = source.environmentId;
  const environment =
    environmentId === null ? null : await environments.get(environmentId);
  try {
    const fork = await threads.fork(source.id, {
      sourceSeqEnd: context.message.sourceSeqEnd,
      ...(source.title === null ? {} : { title: source.title }),
      environment: {
        type: "provider",
        environmentProviderId: WORKTREE_PROVIDER_ID,
        ...(environment === null
          ? {}
          : {
              machine: { type: "existing", hostId: environment.hostId },
            }),
        inputs: {},
      },
    });
    navigate.toThread(fork.id);
  } catch (error) {
    toast.error(
      error instanceof Error
        ? `Could not fork to a new workspace: ${error.message}`
        : "Could not fork to a new workspace.",
    );
  }
}
