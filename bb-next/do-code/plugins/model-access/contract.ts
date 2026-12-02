import type { ModelOption, ModelSource } from "@do-code/protocol"
import { contract, op, service, type Static, Type } from "@do-code/plugin"

/** Whose sign-in: the caller's own, or a workspace's, for everyone in it. */
const Scope = Type.Union([Type.Literal("personal"), Type.Literal("workspace")])
export type Scope = Static<typeof Scope>
const Kind = Type.Union([Type.Literal("subscription"), Type.Literal("key")])

/** `scope` and, for a workspace's sign-ins, which workspace. Default: the caller's current one. */
const Holder = { scope: Scope, workspaceId: Type.Optional(Type.String()) }

/**
 * One account: a holder's sign-in to a provider. A holder may be signed in to one provider with
 * several accounts (two Claude subscriptions, say), each kept under an id of its own. The first
 * one a holder signed in with has the provider's id for its own.
 */
const AccountRef = Type.Object({
  scope: Scope,
  /** For a workspace's account outside the thread's own workspace: which workspace. */
  workspaceId: Type.Optional(Type.String()),
  accountId: Type.String(),
})
export type AccountRef = Static<typeof AccountRef>

/** An account as the composer offers it. */
export const AccountShape = Type.Object({
  scope: Scope,
  accountId: Type.String(),
  label: Type.String(),
  kind: Kind,
  subscription: Type.Boolean(),
  /** Its holder's default for the provider. */
  default: Type.Boolean(),
})
export type Account = Static<typeof AccountShape>

/** A sign-in as anyone may see it. The credential is in none of it. */
export const SignInShape = Type.Object({
  provider: Type.String(),
  /** Which of the holder's accounts with the provider. */
  accountId: Type.String(),
  /** What the person called it: "Work Max". The provider's name where nobody said. */
  label: Type.String(),
  /** The account a thread uses where it chose none. */
  default: Type.Boolean(),
  /** The provider's name, for people. */
  name: Type.String(),
  kind: Kind,
  /** A plan paid by the month: its use is counted in tokens and costs nothing by the token. */
  subscription: Type.Boolean(),
  scope: Scope,
  /** Who signed in, and when (milliseconds since the epoch). */
  by: Type.Object({ id: Type.Union([Type.String(), Type.Null()]), name: Type.String() }),
  at: Type.Number(),
  /** For a subscription: when its token runs out. It is exchanged for a new one before then. */
  expiresAt: Type.Optional(Type.Number()),
  /** How many models it offers. */
  models: Type.Number(),
})
export type SignIn = Static<typeof SignInShape>

export const ProviderShape = Type.Object({
  id: Type.String(),
  name: Type.String(),
  /** One of the few shown ahead of the rest. */
  featured: Type.Boolean(),
  /** The ways it can be signed in to: `subscription` and `key`, either or both. */
  methods: Type.Array(
    Type.Object({ kind: Kind, label: Type.String(), subscription: Type.Boolean() }),
  ),
})
export type ProviderInfo = Static<typeof ProviderShape>

const Link = Type.Object({ url: Type.String(), label: Type.Optional(Type.String()) })

/**
 * Where a sign-in under way stands, as data to draw. Any of `authUrl` (a page to open),
 * `deviceCode` (a short code to enter at the provider's page) and `prompt` (something to answer
 * with `completeSignIn`) may be there at once; `status` says whether it is still going.
 *
 * - A subscription that ends in a code to paste: `authUrl` and a `prompt` of type
 *   `manual_code` (or `text`). Open the page, paste the code back.
 * - A subscription by device code: `deviceCode`, no prompt. Ask `signIn` again (with `wait`)
 *   until `status` is `done`.
 * - A provider that offers several ways: a `prompt` of type `select` with `options`; answer
 *   with an option's id, and the next step follows.
 * - A key through `startSignIn`: a `prompt` of type `secret`. `setKey` does it in one call.
 */
export const StepShape = Type.Object({
  /** The sign-in under way. */
  id: Type.String(),
  /** Counts up whenever anything here changes. */
  rev: Type.Number(),
  provider: Type.String(),
  kind: Kind,
  scope: Scope,
  status: Type.Union([
    Type.Literal("waiting"),
    Type.Literal("done"),
    Type.Literal("failed"),
    Type.Literal("cancelled"),
  ]),
  prompt: Type.Union([
    Type.Null(),
    Type.Object({
      id: Type.String(),
      type: Type.Union([
        Type.Literal("text"),
        Type.Literal("secret"),
        Type.Literal("select"),
        Type.Literal("manual_code"),
      ]),
      message: Type.String(),
      /** The question may be answered with nothing: an empty `code` is taken. */
      allowEmpty: Type.Optional(Type.Boolean()),
      placeholder: Type.Optional(Type.String()),
      options: Type.Optional(
        Type.Array(
          Type.Object({
            id: Type.String(),
            label: Type.String(),
            description: Type.Optional(Type.String()),
          }),
        ),
      ),
    }),
  ]),
  authUrl: Type.Union([
    Type.Null(),
    Type.Object({ url: Type.String(), instructions: Type.Optional(Type.String()) }),
  ]),
  deviceCode: Type.Union([
    Type.Null(),
    Type.Object({
      userCode: Type.String(),
      verificationUri: Type.String(),
      expiresAt: Type.Optional(Type.Number()),
    }),
  ]),
  progress: Type.Union([Type.String(), Type.Null()]),
  notes: Type.Array(
    Type.Object({ message: Type.String(), links: Type.Optional(Type.Array(Link)) }),
  ),
  error: Type.Union([Type.String(), Type.Null()]),
  /** The sign-in it came to, once `status` is `done`. */
  signIn: Type.Optional(SignInShape),
})
export type Step = Static<typeof StepShape>

const By = Type.Object({ id: Type.Union([Type.String(), Type.Null()]), name: Type.String() })

/** What a thread is told when it asks what a provider's requests are made with. */
export type Resolved = {
  source: Exclude<ModelSource, "deployment"> | null
  /** The credential, sealed for the holder it is kept with. Opened only in the thread's actor. */
  sealed?: string
  /** Which account it is. */
  account?: AccountRef
  holder?: string
  subscription?: boolean
  /** Who the thread is its owner's, for the words of a missing sign-in. */
  owner: string | null
  providerName: string
}

/** What a plugin's request to a model is made with, outside any thread. */
export type PluginResolved = {
  source: Exclude<ModelSource, "deployment"> | null
  /** Sealed for `holder`, as a thread is given it. */
  sealed?: string
  holder?: string
  subscription?: boolean
  providerName: string
}

/** Who pays for what a thread's model spends. */
export type Payer = { paidBy: ModelSource; subscription: boolean }

export const modelAccess = contract("model-access", {
  providers: op({
    scope: "app",
    input: Type.Object({}),
    output: Type.Object({ providers: Type.Array(ProviderShape) }),
    description: "The model providers that can be signed in to, and how",
    doors: { http: { method: "GET", path: "/model-access/providers" } },
  }),
  list: op({
    scope: "app",
    input: Type.Object(Holder),
    output: Type.Object({ workspaceId: Type.String(), signIns: Type.Array(SignInShape) }),
    description: "The sign-ins of a person or a workspace, without their credentials",
    doors: { http: { method: "GET", path: "/model-access/sign-ins" } },
  }),
  startSignIn: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      ...Holder,
      provider: Type.String(),
      kind: Type.Optional(Kind),
      /** Sign this account in again. Default: a new account beside any there are. */
      accountId: Type.Optional(Type.String()),
      label: Type.Optional(Type.String({ maxLength: 60 })),
    }),
    output: Type.Object({ step: StepShape }),
    description: "Begin signing in to a provider: the answer is the next step for the person",
    doors: { http: { method: "POST", path: "/model-access/sign-ins/start" } },
  }),
  /** Where the sign-in under way stands. `wait` (ms, at most 25000) holds the answer until it moves past `rev`. */
  signIn: op({
    scope: "app",
    input: Type.Object({
      ...Holder,
      provider: Type.String(),
      rev: Type.Optional(Type.Number()),
      wait: Type.Optional(Type.Number()),
    }),
    output: Type.Object({ step: Type.Union([StepShape, Type.Null()]) }),
    description: "The step a sign-in under way has come to",
    doors: { http: { method: "GET", path: "/model-access/sign-ins/step" } },
  }),
  completeSignIn: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      ...Holder,
      provider: Type.String(),
      /**
       * What the person answers the step's prompt with: the pasted code, or an option's id.
       * Empty where the prompt says `allowEmpty`.
       */
      code: Type.String({ maxLength: 8192 }),
      /** The prompt it answers. Default: the one that stands. */
      promptId: Type.Optional(Type.String()),
    }),
    output: Type.Object({ step: StepShape }),
    secret: ["code"],
    description: "Answer a sign-in's question: the code the provider showed, or a choice",
    doors: { http: { method: "POST", path: "/model-access/sign-ins/complete" } },
  }),
  cancelSignIn: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ ...Holder, provider: Type.String() }),
    output: Type.Object({ ok: Type.Boolean() }),
    description: "Give up a sign-in under way",
    doors: { http: { method: "POST", path: "/model-access/sign-ins/cancel" } },
  }),
  setKey: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      ...Holder,
      provider: Type.String(),
      key: Type.String({ minLength: 1, maxLength: 8192 }),
      /** Replace this account's key. Default: a new account beside any there are. */
      accountId: Type.Optional(Type.String()),
      label: Type.Optional(Type.String({ maxLength: 60 })),
    }),
    output: Type.Object({ signIn: SignInShape }),
    secret: ["key"],
    description: "Sign in to a provider with a key",
    doors: { http: { method: "PUT", path: "/model-access/sign-ins/key" } },
  }),
  signOut: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      ...Holder,
      provider: Type.String(),
      /** The one account to sign out of. Default: every account with the provider. */
      accountId: Type.Optional(Type.String()),
    }),
    output: Type.Object({ ok: Type.Boolean() }),
    description: "Sign out of a provider",
    doors: { http: { method: "DELETE", path: "/model-access/sign-ins" } },
  }),
  /** Name an account, or make it the one its holder's threads use where they chose none. */
  updateAccount: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      ...Holder,
      accountId: Type.String(),
      label: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
      default: Type.Optional(Type.Literal(true)),
    }),
    output: Type.Object({ signIn: SignInShape }),
    description: "Rename a model sign-in, or make it the default for its provider",
    doors: { http: { method: "PATCH", path: "/model-access/sign-ins/account" } },
  }),

  /**
   * The accounts a thread can run a provider's models on, and which it uses. Without
   * `threadId`: what a new thread in `workspaceId` would use.
   */
  accounts: op({
    scope: "app",
    audit: false,
    input: Type.Object({
      provider: Type.String(),
      threadId: Type.Optional(Type.String()),
      workspaceId: Type.Optional(Type.String()),
    }),
    output: Type.Object({
      provider: Type.String(),
      providerName: Type.String(),
      accounts: Type.Array(AccountShape),
      /** What the thread chose itself, or its parent did for it; null: its default. */
      chosen: Type.Union([AccountRef, Type.Null()]),
      /** Where the choice comes from. */
      via: Type.Union([Type.Literal("thread"), Type.Literal("parent"), Type.Literal("default")]),
      /** The account its next request is made with, or none. */
      inUse: Type.Union([AccountRef, Type.Null()]),
      /** The account it would use with no choice of its own. */
      byDefault: Type.Union([AccountRef, Type.Null()]),
      /** Only a thread's owner chooses for it. */
      canChoose: Type.Boolean(),
    }),
    description: "The accounts a thread can use for a provider, and the one it uses",
    doors: { http: { method: "GET", path: "/model-access/accounts" } },
  }),
  /**
   * Choose the account a thread's requests to a provider are made with, from its next request
   * on. `null`: the default again. Without `threadId`: the account new threads start on.
   */
  choose: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      provider: Type.String(),
      threadId: Type.Optional(Type.String()),
      workspaceId: Type.Optional(Type.String()),
      account: Type.Union([AccountRef, Type.Null()]),
    }),
    output: Type.Object({ ok: Type.Boolean() }),
    description: "Choose which account a thread uses for a model provider",
    doors: { http: { method: "PUT", path: "/model-access/accounts" } },
  }),
  /** In a thread: the account it chose for a provider, or its parent's. */
  choice: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      provider: Type.String(),
      /** Set, rather than read. */
      set: Type.Optional(Type.Boolean()),
      account: Type.Optional(Type.Union([AccountRef, Type.Null()])),
    }),
    output: Type.Object({
      account: Type.Union([AccountRef, Type.Null()]),
      via: Type.Union([Type.Literal("thread"), Type.Literal("parent"), Type.Null()]),
    }),
  }),

  /** In the holder's actor: everything above, once the gateway has said who may. */
  held: op({
    scope: "workspace",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      workspaceId: Type.String(),
      action: Type.String(),
      scope: Scope,
      provider: Type.Optional(Type.String()),
      kind: Type.Optional(Kind),
      accountId: Type.Optional(Type.String()),
      label: Type.Optional(Type.String()),
      /** For a person's own: the thread's workspace, which a default may name an account of. */
      threadWorkspace: Type.Optional(Type.String()),
      /** Say which account, without the credential or exchanging a token. */
      peek: Type.Optional(Type.Boolean()),
      account: Type.Optional(Type.Union([AccountRef, Type.Null()])),
      value: Type.Optional(Type.String()),
      promptId: Type.Optional(Type.String()),
      rev: Type.Optional(Type.Number()),
      wait: Type.Optional(Type.Number()),
      by: Type.Optional(By),
      /** The holder is offered the models the deployment added to a provider's list. */
      extra: Type.Optional(Type.Boolean()),
    }),
    output: Type.Unknown(),
    secret: ["value"],
  }),
  /** In the gateway, for a thread: whose sign-in its requests to a provider are made with. */
  resolve: op({
    scope: "app",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      provider: Type.String(),
      /** The thread's own choice, or its parent's. */
      account: Type.Optional(Type.Union([AccountRef, Type.Null()])),
    }),
    output: Type.Unknown(),
  }),
  /**
   * What a plugin's request to a provider is made with, where there is no thread: a plugin of
   * a person's own workspace (`ownerId`) on their sign-ins, a team's on the team's. Null
   * `source`: neither is signed in, and only the deployment's key is left.
   */
  pluginCredential: op({
    scope: "app",
    internal: true,
    audit: false,
    input: Type.Object({
      ownerId: Type.Union([Type.String(), Type.Null()]),
      workspaceId: Type.String(),
      provider: Type.String(),
    }),
    output: Type.Unknown(),
  }),
  /** In a thread: who pays for what one of its models spends, as last resolved. */
  payer: service<(model: string) => Promise<Payer>>({
    description: "Who pays for a thread's model",
  }),
})

export type Offered = { models: ModelOption[] }
