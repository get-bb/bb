import { toast } from "sonner";
import {
  experimental_useProviders as useProviders,
  experimental_useThread as useThread,
  type ExperimentalMessageActionDataInput,
  type ExperimentalMessageActionItemInput,
} from "@get-bb/plugin-sdk/app";

const WORKTREE_PROVIDER_ID = "git-worktree";

export function useForkable({
  threadId,
}: ExperimentalMessageActionDataInput): boolean {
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
  context: Pick<
    ExperimentalMessageActionItemInput<boolean>,
    "message" | "sdk" | "navigate"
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
