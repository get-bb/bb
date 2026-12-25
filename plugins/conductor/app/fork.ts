import { toast } from "sonner";
import type { Navigate } from "@get-bb/plugin";
import type { AppContext } from "@get-bb/plugin/app";
import {
  useProviders,
  useThread,
  type MessageActionDataInput,
  type MessageActionItemInput,
} from "@get-bb/plugin/experimental-ui";
import type { Sdk } from "@get-bb/plugin/experimental";

const WORKTREE_PROVIDER_ID = "git-worktree";

export function useForkable({ threadId }: MessageActionDataInput): boolean {
  const { thread } = useThread(threadId);
  const { providers } = useProviders();
  return (
    thread !== null &&
    thread.environmentId !== null &&
    thread.archivedAt === null &&
    providers.some(
      (provider) =>
        provider.id === thread.providerId && provider.capabilities.supportsFork,
    )
  );
}

export async function forkToNewWorkspace(
  context: Pick<MessageActionItemInput<unknown>, "message"> &
    Pick<
      AppContext<readonly [typeof Navigate, typeof Sdk]>,
      "navigate" | "sdk"
    >,
): Promise<void> {
  const { sdk, navigate } = context;
  const source = await sdk.threads.get({
    threadId: context.message.threadId,
  });
  const environmentId = source.environmentId;
  const environment =
    environmentId === null
      ? null
      : await sdk.environments.get({ environmentId });
  try {
    const fork = await sdk.threads.fork({
      sourceThreadId: source.id,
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
