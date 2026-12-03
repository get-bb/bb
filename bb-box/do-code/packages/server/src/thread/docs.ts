import { checkpointDocument } from "../document-checkpoints.ts";
import type { InteractionMode, ThinkingLevel, ThreadKind, ThreadStatus } from "@do-code/protocol";
import { defineDoc } from "@earendil-works/pi-durable";

export const DEFAULT_THREAD_TITLE = "New thread";

/** What a thread knows about itself. Who may reach it is the gateway's to say, not this. */
export type ThreadRecord = {
  kind: ThreadKind;
  title: string;
  /**
   * The person who created it, and the only one who writes in it: the thread acts as them. A
   * thread another thread started, or a schedule's run, is its parent's creator's. Null only
   * for a thread the host started with no thread above it.
   */
  createdBy: string | null;
  parentId: string | null;
  private: boolean;
  /** `provider/modelId` it runs on. */
  model: string;
  thinking: ThinkingLevel;
  /** The composer's mode. Absent in a thread from before there was one. */
  interactionMode?: InteractionMode;
  /** The tools the model is not offered: they are left out of each request made of it. */
  withheld?: string[];
  /**
   * Absent in a thread whose `withheld` tools were taken from its conversation, which is how
   * they were kept from the model before: the next look at them gives them back to it.
   */
  withheldByRequest?: boolean;
  /**
   * The deferred tools (`deferred.ts`) this thread has been looked at for: one it called before
   * the tool was deferred goes on being offered it. A tool deferred later is looked for then.
   */
  deferredSeen?: string[];
  /** When the gateway set the thread up: 0 until then. */
  createdAt: number;
  /** The status the directory was last told, so that it is told only of changes. */
  told: ThreadStatus;
  /** The timezone of whoever wrote last, learned from their client. */
  timezone: string | null;
};

export const ThreadDoc = defineDoc<ThreadRecord>({
  kind: "docode.thread",
  version: 1,
  scope: "session",
  checkpointWhen: checkpointDocument,
  initial: () => ({
    kind: "chat",
    title: DEFAULT_THREAD_TITLE,
    createdBy: null,
    parentId: null,
    private: false,
    model: "",
    thinking: "medium",
    createdAt: 0,
    told: "idle",
    timezone: null,
  }),
});

/** Whether the gateway has set the thread up (`threads.init`). */
export const isSetUp = (
  record: Readonly<ThreadRecord> | undefined,
): record is Readonly<ThreadRecord> => record !== undefined && record.createdAt !== 0;
