import type { PluginDefinition } from "@do-code/plugin"
import { createComputerLinkActor } from "@do-code/computers"
import { PING_FRAME, PONG_FRAME } from "@do-code/protocol"
import {
  createDurableActorClass,
  d1Database,
  durableObjectNamespace,
  r2Blobs,
} from "@do-code/runtime/cloudflare"
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers"
import type { Provider } from "@earendil-works/pi-ai/models"
import { readConfig } from "./config.ts"
import { createDeployment, type Deployment } from "./deployment.ts"
import { createDeploymentModels, type DeploymentModels } from "./models.ts"
import { makeOffloaded, type ModelOffload, offloadProviders, startsReply } from "./model-offload.ts"
import { tellJobsEnded } from "./rpc.ts"
import type { DaemonBundle, Platform, SessionUser } from "./platform.ts"

/**
 * A failure, as a line of the Worker's log. Workers Logs keeps an Error's stack and drops its
 * first line, the one with the message, so the message is written out with it.
 */
const reportError = (error: unknown) =>
  console.error(
    error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ""}` : error,
  )

export type Env = {
  DB: D1Database
  THREAD: DurableObjectNamespace
  WORKSPACE: DurableObjectNamespace
  COMPUTER: DurableObjectNamespace
  BLOBS: R2Bucket
  /**
   * The Workflow that makes threads' requests to a model (`ModelWorkflow`). Without it, or with
   * `DOCODE_MODEL_OFFLOAD=off`, a thread makes them itself, as it always did. The request that
   * starts a reply to a person is made by the thread either way, unless `DOCODE_MODEL_OFFLOAD` is
   * `all` (`startsReply`).
   */
  MODEL_WORKFLOW?: Workflow<ModelRequestParams>
} & Record<string, string | undefined>

/** What a model request's Workflow instance is started with: which thread, which request. */
export type ModelRequestParams = { thread: string; job: string }

/**
 * Whether this deployment is frozen (`DOCODE_FROZEN`), or only passes requests on to the server
 * its data was moved to (`DOCODE_FORWARD_TO`): either way nothing here may change what it holds.
 * Both are set as secrets of the Worker, so that they take effect at once and a deploy keeps them.
 */
export const isFrozen = (env: Env): boolean =>
  (env.DOCODE_FROZEN ?? "") !== "" || (env.DOCODE_FORWARD_TO ?? "") !== ""

export type CloudflareEntryOptions = {
  /** The plugins compiled into the deployment. */
  readonly plugins: readonly PluginDefinition[]
  readonly authenticate?: (request: Request) => Promise<SessionUser | undefined>
  /** What a page under its link is served as: see `Platform.decoratePage`. */
  readonly decoratePage?: (html: string) => string
  readonly models?: DeploymentModels
  /** The daemon to hand out at `/daemon.js`, where one was built into the Worker. */
  readonly daemon?: () => Promise<DaemonBundle | undefined>
  /**
   * The model providers people can sign in to, as the thread's plugins have them: the ones a
   * request made outside the thread can be made with, beside the deployment's own.
   */
  readonly modelProviders?: (env: Env) => readonly Provider[]
}

/**
 * The deployment on Cloudflare: each thread and each workspace is a Durable Object with its own
 * SQLite storage, the app database is D1, and blobs are in R2. The Worker in front is the
 * gateway. A Durable Object builds the same deployment from its own bindings, so that an actor
 * can run what belongs to the gateway without a way back to it.
 */
export function createCloudflareEntry(options: CloudflareEntryOptions) {
  // One per isolate. A Worker and each Durable Object are isolates of their own.
  let built: Deployment | undefined
  let providers: Map<string, Provider> | undefined
  /**
   * The providers a request made by `ModelWorkflow` can be made with, by id: the deployment's
   * own first, as a thread has them, and then those of sign-ins.
   */
  const providersOf = (env: Env, models: DeploymentModels): Map<string, Provider> => {
    return (providers ??= offloadProviders(models, options.modelProviders?.(env)))
  }
  const deployment = (env: Env): Deployment => {
    if (built !== undefined) return built
    const config = readConfig(env)
    const models = options.models ?? createDeploymentModels(config)
    const workflow = env.MODEL_WORKFLOW
    const modelOffload: ModelOffload | undefined =
      workflow === undefined || env.DOCODE_MODEL_OFFLOAD === "off"
        ? undefined
        : {
            providers: new Set(providersOf(env, models).keys()),
            send: async (thread, job) => {
              await workflow.create({ id: job, params: { thread, job } })
            },
            // The start of a reply is made by the thread, so that the person who wrote does not
            // wait for a Workflow to start; the turns after it are sent. `all`: every one is.
            ...(env.DOCODE_MODEL_OFFLOAD === "all" ? {} : { makesHere: startsReply }),
          }
    const platform: Platform = {
      target: "cloudflare",
      config,
      env,
      db: d1Database(env.DB),
      authDatabase: env.DB,
      // What one request starts another must not wait for: see `getAuth`.
      authPerRequest: true,
      threads: durableObjectNamespace(env.THREAD),
      workspaces: durableObjectNamespace(env.WORKSPACE),
      computers: durableObjectNamespace(env.COMPUTER),
      uploads: r2Blobs(env.BLOBS, "uploads/"),
      ...(options.daemon === undefined ? {} : { daemon: options.daemon }),
      models,
      ...(modelOffload === undefined ? {} : { modelOffload }),
      plugins: options.plugins,
      ...(options.authenticate === undefined ? {} : { authenticate: options.authenticate }),
      ...(options.decoratePage === undefined ? {} : { decoratePage: options.decoratePage }),
      onReport: reportError,
    }
    return (built = createDeployment(platform))
  }

  /** One Durable Object per thread. */
  const ThreadObject = createDurableActorClass<Env>({
    create: (host, env) => deployment(env).threadActor(host),
    blobs: (env, name) => r2Blobs(env.BLOBS, `threads/${encodeURIComponent(name)}/`),
    exportSecret: (env) => env.DOCODE_AUTH_SECRET,
    frozen: isFrozen,
  })

  /** One Durable Object per workspace. Its members' sockets hibernate with it. */
  const WorkspaceObject = createDurableActorClass<Env>({
    create: (host, env) => deployment(env).workspaceActor(host),
    blobs: (env, name) => r2Blobs(env.BLOBS, `workspaces/${encodeURIComponent(name)}/`),
    exportSecret: (env) => env.DOCODE_AUTH_SECRET,
    frozen: isFrozen,
    socketAutoResponse: { request: PING_FRAME, response: PONG_FRAME },
  })

  /** One Durable Object per paired computer. Its daemon's socket hibernates with it. */
  const ComputerObject = createDurableActorClass<Env>({
    create: (host, env) =>
      createComputerLinkActor(host, {
        daemonVersion: async () => (await options.daemon?.())?.version,
        // A short request to the thread when a command it left running ends: the thread is
        // not kept in memory, nor this link, while the command runs.
        onJobEnded: (scope, jobs) => tellJobsEnded(durableObjectNamespace(env.THREAD), scope, jobs),
      }),
    blobs: (env, name) => r2Blobs(env.BLOBS, `computers/${encodeURIComponent(name)}/`),
    exportSecret: (env) => env.DOCODE_AUTH_SECRET,
    frozen: isFrozen,
    socketAutoResponse: { request: PING_FRAME, response: PONG_FRAME },
  })

  /**
   * Make one request a thread handed over (`model-offload.ts`): ask the thread for it, stream it
   * from the provider, and tell the thread how it goes. A Workflow's step may wait for as long as
   * a model writes and is billed for its CPU only, and each request is an instance of its own, so
   * that one long reply never holds another up.
   */
  const makeModelRequest = async (env: Env, params: ModelRequestParams): Promise<void> => {
    const platform = deployment(env).platform
    const outcome = await makeOffloaded({
      threads: durableObjectNamespace(env.THREAD),
      threadId: params.thread,
      job: params.job,
      providers: providersOf(env, platform.models),
      ...(Number(env.DOCODE_MODEL_IDLE_MS) > 0 ? { idleMs: Number(env.DOCODE_MODEL_IDLE_MS) } : {}),
      onReport: reportError,
    })
    console.log(`[model] made elsewhere ${JSON.stringify({ thread: params.thread, ...outcome })}`)
  }

  /** The Workflow behind `MODEL_WORKFLOW`: one instance per request to a model. */
  class ModelWorkflow extends WorkflowEntrypoint<Env, ModelRequestParams> {
    override async run(event: WorkflowEvent<ModelRequestParams>, step: WorkflowStep) {
      // Never made twice: a request a thread no longer knows is let go of, and one that failed
      // is the thread's to try again, which it does when it hears nothing more of it.
      await step.do(
        "request",
        { retries: { limit: 0, delay: 1_000 }, timeout: "2 hours" },
        async () => {
          await makeModelRequest(this.env, event.payload)
          return true
        },
      )
    }
  }

  return {
    ThreadObject,
    WorkspaceObject,
    ComputerObject,
    ModelWorkflow,
    deployment,
    fetch: (request: Request, env: Env) => deployment(env).fetch(request),
  }
}
