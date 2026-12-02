import type { Complete, Decide, PluginModel, PluginModels } from "@do-code/isolate"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import { isPersonalWorkspace, personalWorkspaceId } from "@do-code/protocol"
import { readConfig } from "@do-code/server"
import type { AnyModel, Credential } from "@earendil-works/pi-ai"
import { isModelType, type Models, type Provider } from "@earendil-works/pi-ai/models"
import { askModel, decideWith, pluginModelsWith, splitModel } from "../model-access/ask.ts"
import { modelAccess, type PluginResolved } from "../model-access/contract.ts"
import { modelProviders, nameOf } from "../model-access/providers.ts"
import { open } from "../model-access/seal.ts"
import { type ModelTier, tierDefaults } from "../model-access/tiers.ts"

/** A setting that is a list: its entries, comma-separated. */
const listed = (value: string | undefined): string[] =>
  (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)

/** What answers the plugins of one workspace when they ask a model. */
export type PluginAsking = {
  complete: Complete
  decide: Decide
  /** The models the plugins of the workspace may ask, and the deployment's defaults. */
  listModels: () => Promise<PluginModels>
  /**
   * The model a thread a plugin starts out of sight runs on: the one it named, checked, else the
   * default of the tier. Throws, saying why, for a model it may not ask or one that cannot run
   * an agent; null where there is no default.
   */
  agentModel: (choice: { model?: string; tier: ModelTier }) => Promise<string | null>
}

/** A model of pi-ai's as a plugin is told of it, or nothing for a kind a plugin cannot ask. */
function described(
  model: AnyModel,
  from: Provider | undefined,
  source: PluginModel["source"],
): PluginModel | null {
  const kind = isModelType(model, "classifier")
    ? ("decision" as const)
    : isModelType(model, "chat")
      ? ("chat" as const)
      : null
  if (kind === null) return null
  const cost = (model as { cost?: { input?: unknown; output?: unknown } }).cost
  const price = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : undefined
  const inputCost = price(cost?.input)
  const outputCost = price(cost?.output)
  return {
    id: `${model.provider}/${model.id}`,
    name: model.name,
    provider: from === undefined ? model.provider : nameOf(from),
    kind,
    ...(inputCost === undefined ? {} : { inputCost }),
    ...(outputCost === undefined ? {} : { outputCost }),
    source,
  }
}

/**
 * How the plugins installed in `home` (a person's own workspace, or a team's) ask a model, from
 * a thread or beside the workspace alike. The models they may ask are those that can be asked
 * on the sign-ins a thread of the workspace's own would use (a person's own plugin on that
 * person's sign-ins, a team's on the team's), and the deployment's key: a plugin names one of
 * them, or is given the deployment's default (`tierDefaults`). The credential comes sealed, as
 * a thread's does, and is opened only here, for the one request.
 */
export function pluginAsking(
  bb: TrustedServerApi,
  home: string,
  providers: () => readonly Provider[] = () => modelProviders(listed(bb.env.DOCODE_EXTRA_MODELS)),
): PluginAsking {
  const ownerId = isPersonalWorkspace(home) ? home.slice(personalWorkspaceId("").length) : null
  const secret = bb.env.DOCODE_AUTH_SECRET ?? ""
  const openrouterApiKey = readConfig(bb.env).openrouterApiKey

  /** pi-ai's models to ask with, noting whose sign-in each provider's request used. */
  const reach = () => {
    const found = new Map<string, PluginResolved>()
    const credential = async (providerId: string): Promise<Credential | undefined> => {
      const resolved = (await bb.call(modelAccess.pluginCredential, {
        ownerId,
        workspaceId: home,
        provider: providerId,
      })) as PluginResolved
      found.set(providerId, resolved)
      if (resolved.sealed === undefined || resolved.holder === undefined) return undefined
      return open<Credential>(secret, resolved.holder, resolved.sealed)
    }
    const all = providers()
    const models = pluginModelsWith({
      providers: all,
      credential,
      ...(openrouterApiKey === undefined ? {} : { openrouterApiKey }),
    })
    /** Whose sign-in a provider's request is made on: the deployment's where it is nobody's. */
    const sourceOf = (provider: string): PluginModel["source"] =>
      found.get(provider)?.source ?? "deployment"
    return { all, models, found, sourceOf }
  }

  /** A model the plugin named, if it may ask it: else a sentence saying why not. */
  const check = async (models: Models, model: string) => {
    const { provider, id } = splitModel(model)
    const available = await models.getAllAvailable(provider).catch(() => [])
    const one = available.find((entry) => entry.id === id)
    if (one === undefined) {
      throw new Error(
        `${model} is not one of the models this plugin may ask: bb.models.list() says which are`,
      )
    }
    return one
  }

  /** The model a request is made with, and pi-ai's models to ask it with. */
  const prepare = async (request: { model?: string; tier: ModelTier }) => {
    const reached = reach()
    let model: string
    if (request.model !== undefined) {
      await check(reached.models, request.model)
      model = request.model
    } else {
      const fallback = tierDefaults(bb.env)[request.tier]
      if (fallback === null) {
        throw new Error(
          "This deployment has no default model for plugins: name one of bb.models.list() as `model`",
        )
      }
      model = fallback
    }
    const { provider } = splitModel(model)
    /** Whose sign-in paid, once the request was made: the deployment's where it was nobody's. */
    const paidBy = () => reached.sourceOf(provider)
    /** A failure where nobody was signed in is said as that. */
    const said = (error: string | undefined) => {
      const resolved = reached.found.get(provider)
      if (error === undefined || resolved === undefined || resolved.source !== null) return error
      if (provider === "openrouter" && openrouterApiKey !== undefined) return error
      return `Not signed in to ${resolved.providerName}: ${model} needs a sign-in this plugin may use, and there is none (${error})`
    }
    return { model, models: reached.models, paidBy, said }
  }

  return {
    async listModels() {
      const { all, models, sourceOf } = reach()
      const byId = new Map(all.map((from) => [from.id, from]))
      const available = await models.getAllAvailable()
      const seen = new Set<string>()
      const list: PluginModel[] = []
      for (const model of available) {
        const one = described(model, byId.get(model.provider), sourceOf(model.provider))
        if (one === null || seen.has(one.id)) continue
        seen.add(one.id)
        list.push(one)
      }
      const defaults = tierDefaults(bb.env)
      return { models: list, defaults: { decide: defaults.decide, chat: defaults.small } }
    },
    async agentModel({ model, tier }) {
      if (model === undefined) return tierDefaults(bb.env)[tier]
      const one = await check(reach().models, model)
      if (!isModelType(one, "chat")) {
        throw new Error(`${model} only answers decisions: an agent needs a chat model`)
      }
      return model
    },
    async complete(request) {
      const { model, models, paidBy, said } = await prepare(request)
      const answer = await askModel(models, model, request)
      const error = said(answer.error)
      return { ...answer, paidBy: paidBy(), ...(error === undefined ? {} : { error }) }
    },
    async decide(request) {
      const { model, models, paidBy, said } = await prepare(request)
      const answer = await decideWith(models, model, request)
      const error = said(answer.error)
      return { ...answer, paidBy: paidBy(), ...(error === undefined ? {} : { error }) }
    },
  }
}
