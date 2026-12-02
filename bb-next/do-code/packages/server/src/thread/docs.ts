import { checkpointDocument } from "../document-checkpoints.ts"
import type {
  InteractionMode,
  ThinkingLevel,
  ThreadKind,
  ThreadPause,
  ThreadStatus,
} from "@do-code/protocol"
import { defineDoc } from "@earendil-works/pi-durable"

export const DEFAULT_THREAD_TITLE = "New thread"

/** What a thread knows about itself. Who may reach it is the gateway's to say, not this. */
export type ThreadRecord = {
  /** Empty until the gateway has set the thread up. */
  workspaceId: string
  kind: ThreadKind
  title: string
  /** The person who started it. Null for one a schedule or another thread started. */
  createdBy: string | null
  /** The person it is answering: whoever wrote last. */
  answering: string | null
  parentId: string | null
  private: boolean
  /** `provider/modelId` it runs on. */
  model: string
  thinking: ThinkingLevel
  /** The composer's mode. Absent in a thread from before there was one. */
  interactionMode?: InteractionMode
  /** The tools the model is not offered: they are left out of each request made of it. */
  withheld?: string[]
  /**
   * Absent in a thread whose `withheld` tools were taken from its conversation, which is how
   * they were kept from the model before: the next look at them gives them back to it.
   */
  withheldByRequest?: boolean
  /**
   * The deferred tools (`deferred.ts`) this thread has been looked at for: one it called before
   * the tool was deferred goes on being offered it. A tool deferred later is looked for then.
   */
  deferredSeen?: string[]
  createdAt: number
  /** The status the directory was last told, so that it is told only of changes. */
  told: ThreadStatus
  /** The timezone of whoever wrote last, learned from their client. */
  timezone: string | null
  /**
   * For a session on a place's thread: the place, and the message whose replies the thread is.
   * What the agent says is written there (`channels.postAsAgent`). Absent for a solo session.
   */
  channel?: { channelId: string; messageId: string }
  /**
   * A session on a place that waits for someone to pay for it: nothing it is sent runs (it is
   * held in its queue) until someone takes it over (`threads.payerChanged`). Absent while it can
   * run, and always for a solo session.
   */
  paused?: ThreadPause
}

export const ThreadDoc = defineDoc<ThreadRecord>({
  kind: "docode.thread",
  version: 1,
  scope: "session",
  checkpointWhen: checkpointDocument,
  initial: () => ({
    workspaceId: "",
    kind: "chat",
    title: DEFAULT_THREAD_TITLE,
    createdBy: null,
    answering: null,
    parentId: null,
    private: false,
    model: "",
    thinking: "medium",
    createdAt: 0,
    told: "idle",
    timezone: null,
  }),
})
