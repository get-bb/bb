import type { AccessRole } from "@bb/domain";
import { publicApiRoutes } from "@bb/server-contract";

/**
 * Something a request names, and the role it takes there. `param` is a path
 * parameter; `body` and `query` are a dotted path to an optional field.
 */
export interface Need {
  on:
    | "thread"
    | "project"
    /** A project, or one thread in it that was shared. */
    | "project-of-thread"
    | "environment"
    | "host"
    | "terminal"
    | "server";
  role: AccessRole;
  from?: { param: string } | { body: string } | { query: string };
  /** Only when the body has a field other than this one. */
  unlessOnly?: string;
  /** What a request without the field means. Otherwise the need is skipped. */
  whenMissing?: "server-machine";
}

/**
 * - `anyone`: any signed-in person. The answer holds nothing about others.
 * - `own`: about the caller, such as their devices or preferences. The handler
 *   looks up who that is.
 * - `view`: the handler reads through the caller's view of the database.
 * - `plugin`: the plugin's own rules decide.
 * - `handler`: the handler checks the role, because it depends on more than the
 *   route says.
 * - `owner`: only the owner of this bb.
 */
export type RouteNeed =
  | "anyone"
  | "own"
  | "view"
  | "plugin"
  | "handler"
  | "owner"
  | readonly Need[];

type RouteNeeds<Routes> = {
  readonly [Key in keyof Routes]: Routes[Key] extends {
    path: string;
    method: string;
  }
    ? RouteNeed
    : RouteNeeds<Routes[Key]>;
};

const at =
  (on: Need["on"], param: string) =>
  (role: AccessRole): readonly Need[] => [{ on, role, from: { param } }];
const thread = at("thread", "id");
const project = at("project", "id");
const projectOfThread = at("project-of-thread", "id");
const environment = at("environment", "id");
const host = at("host", "id");
const terminal = at("terminal", "terminalId");
const inBody = (on: Need["on"], role: AccessRole, body: string): Need => ({
  on,
  role,
  from: { body },
});

/**
 * Fields that name something in a query or body. Whatever a request names, the
 * caller has to be able to see it, also when its route forgets to say so.
 */
export const namedFields: Readonly<
  Record<string, "thread" | "project-of-thread" | "environment" | "host">
> = {
  threadId: "thread",
  parentThreadId: "thread",
  senderThreadId: "thread",
  sourceThreadId: "thread",
  lifecycleOwnerThreadId: "thread",
  ownerThreadId: "thread",
  previousThreadId: "thread",
  nextThreadId: "thread",
  projectId: "project-of-thread",
  environmentId: "environment",
  hostId: "host",
};

/** Any path on a machine: only for the person whose machine it is. */
const wholeMachine: readonly Need[] = [
  { ...inBody("host", "admin", "hostId"), whenMissing: "server-machine" },
];
const desktopBrowser: readonly Need[] = [
  inBody("thread", "editor", "threadId"),
  inBody("host", "editor", "hostId"),
];
const workPlace: readonly Need[] = [
  inBody("host", "editor", "environment.hostId"),
  inBody("host", "editor", "environment.workspace.hostId"),
  inBody("host", "editor", "environment.machine.hostId"),
  inBody("environment", "editor", "environment.environmentId"),
  // A new machine costs the owner money.
  inBody("server", "editor", "environment.machine.machineProviderId"),
];

/**
 * What every public route takes. TypeScript fails when a route is missing, and
 * a request that matches no route here is for the owner only.
 */
export const routeNeeds: RouteNeeds<typeof publicApiRoutes> = {
  access: {
    session: "own",
    createPairing: "own",
    redeemPairing: "anyone",
    listCredentials: "own",
    revokeCredential: "own",
    signOut: "own",
    renewToken: "own",
    createLocalSession: "own",
    createDeviceBrowserSession: "own",
    createWebsocketTicket: "own",
    setRequireSignIn: "owner",
  },
  people: {
    // Whoever uses a bb sees the names of everyone who does.
    list: "anyone",
    me: "own",
    rename: "handler",
    remove: "handler",
    access: "handler",
    setRole: "handler",
    setPrivate: "handler",
    setMachines: "handler",
    listInvites: "handler",
    createInvite: "handler",
    revokeInvite: "handler",
    // The token of an invite is a secret of whoever was invited.
    previewInvite: "anyone",
    join: "anyone",
    log: "handler",
    presence: "handler",
    questions: "view",
    shared: "handler",
    shareMachine: host("admin"),
    writeNote: [inBody("thread", "editor", "threadId")],
    setPluginAudience: "owner",
  },
  promptHistory: { list: "own" },
  projects: {
    machineEnvironment: project("admin"),
    replaceMachineEnvironment: project("admin"),
    setMachineEnvironmentVariable: project("admin"),
    deleteMachineEnvironmentVariable: project("admin"),
    list: "view",
    create: [
      { on: "server", role: "editor" },
      inBody("host", "editor", "source.hostId"),
    ],
    sidebarBootstrap: "view",
    get: projectOfThread("viewer"),
    update: project("admin"),
    delete: project("admin"),
    reorder: "owner",
    defaultExecutionOptions: projectOfThread("viewer"),
    newThreadExecution: projectOfThread("viewer"),
    promptHistory: projectOfThread("viewer"),
    // The handlers let an Editor do this only for their own machine.
    createSource: [...project("editor"), inBody("host", "editor", "hostId")],
    updateSource: project("editor"),
    deleteSource: project("editor"),
    listSourceFolders: project("viewer"),
    addSourceFolder: project("editor"),
    updateSourceFolder: project("editor"),
    removeSourceFolder: project("editor"),
    files: project("editor"),
    file: project("editor"),
    hostFile: [
      ...project("editor"),
      { on: "host", role: "editor", from: { param: "hostId" } },
    ],
    paths: project("editor"),
    commands: projectOfThread("editor"),
    skills: projectOfThread("editor"),
    deleteSkill: project("admin"),
    skillContent: projectOfThread("editor"),
    skillFiles: projectOfThread("editor"),
    updateSkill: project("admin"),
    branches: project("editor"),
    branchOptions: project("editor"),
    uploadAttachment: projectOfThread("editor"),
    copyAttachments: projectOfThread("editor"),
    attachmentContent: projectOfThread("viewer"),
  },
  files: {
    read: wholeMachine,
    write: wholeMachine,
    list: wholeMachine,
    listPaths: wholeMachine,
    mkdir: wholeMachine,
    move: wholeMachine,
    remove: wholeMachine,
    createPreview: wholeMachine,
  },
  // The ID is a secret that only the person who made the preview has.
  filePreviews: { content: "anyone" },
  desktopBrowsers: {
    brokerProof: wholeMachine,
    listInstances: wholeMachine,
    listTabs: desktopBrowser,
    createTab: desktopBrowser,
    acquireControl: desktopBrowser,
    openConnection: desktopBrowser,
    releaseControl: desktopBrowser,
    closeTab: desktopBrowser,
    revealTab: desktopBrowser,
    captureTab: desktopBrowser,
    listImportSources: wholeMachine,
    importCookies: wholeMachine,
  },
  hosts: {
    create: "handler",
    createJoinCode: "owner",
    list: "view",
    get: host("viewer"),
    enrollmentCommand: host("admin"),
    reconnect: host("admin"),
    update: host("admin"),
    updatePermissionCeiling: host("admin"),
    retryUpdate: host("admin"),
    reconcile: host("admin"),
    suspend: host("admin"),
    resume: host("admin"),
    retryCleanup: host("admin"),
    delete: host("admin"),
    directory: host("admin"),
    discoveredRepos: host("admin"),
    file: host("admin"),
    cloneDefaultPath: host("editor"),
    pathsExist: host("admin"),
    pickFolder: host("admin"),
    providerCliStatus: host("editor"),
    providerCliInstall: host("admin"),
    providerCliInstallJobStart: host("admin"),
    providerCliInstallJobList: host("admin"),
    providerCliInstallJobGet: host("admin"),
    deleteOldServerCopy: "owner",
    oldServerCopyDeleteJobStart: "owner",
    oldServerCopyDeleteJobGet: "owner",
  },
  server: {
    checkMove: "owner",
    startMove: "owner",
    moveStatus: "owner",
    cancelMove: "owner",
    export: "owner",
    sweepFailures: "owner",
    retrySweepFailures: "owner",
  },
  terminals: {
    list: [
      { on: "thread", role: "editor", from: { query: "threadId" } },
      { on: "environment", role: "editor", from: { query: "environmentId" } },
      { on: "host", role: "admin", from: { query: "hostId" } },
    ],
    create: [
      inBody("thread", "editor", "target.threadId"),
      inBody("environment", "editor", "target.environmentId"),
      inBody("host", "admin", "target.hostId"),
    ],
    get: terminal("editor"),
    update: terminal("editor"),
    restart: terminal("editor"),
    close: terminal("editor"),
    input: terminal("editor"),
    resize: terminal("editor"),
    output: terminal("editor"),
  },
  environments: {
    cleanup: environment("admin"),
    list: "view",
    create: [
      inBody("project", "editor", "projectId"),
      inBody("host", "editor", "hostId"),
      inBody("host", "editor", "machine.hostId"),
    ],
    delete: environment("admin"),
    get: environment("viewer"),
    update: environment("editor"),
    repos: environment("viewer"),
    paths: environment("editor"),
    file: environment("editor"),
    revisionFile: environment("editor"),
    actions: environment("editor"),
    archiveThreads: environment("admin"),
  },
  threadSections: {
    list: "own",
    create: "own",
    update: "own",
    delete: "own",
  },
  threads: {
    list: "view",
    sidebarPage: "view",
    environments: thread("viewer"),
    attachEnvironment: [
      ...thread("editor"),
      inBody("environment", "editor", "environmentId"),
    ],
    detachEnvironment: thread("editor"),
    count: "view",
    running: "view",
    search: "view",
    resolveMentions: "view",
    create: [
      inBody("project-of-thread", "editor", "projectId"),
      inBody("thread", "editor", "parentThreadId"),
      inBody("thread", "editor", "lifecycleOwnerThreadId"),
      inBody("thread", "viewer", "sourceThreadId"),
      ...workPlace,
    ],
    fork: [
      inBody("thread", "editor", "sourceThreadId"),
      inBody("thread", "editor", "lifecycleOwnerThreadId"),
      ...workPlace,
    ],
    get: thread("viewer"),
    // Which section a thread is in is each person's own choice.
    update: [
      ...thread("viewer"),
      { ...thread("editor")[0]!, unlessOnly: "sectionId" },
      inBody("thread", "editor", "parentThreadId"),
    ],
    ancestors: "view",
    descendants: "view",
    cascade: "view",
    pluginMetadata: {
      list: "view",
      get: thread("viewer"),
      update: thread("editor"),
    },
    delete: thread("admin"),
    childSummary: thread("viewer"),
    send: thread("editor"),
    editMessage: thread("editor"),
    retry: thread("editor"),
    queuedMessages: thread("viewer"),
    createQueuedMessage: thread("editor"),
    updateQueuedMessage: thread("editor"),
    sendQueuedMessage: thread("editor"),
    holdQueuedMessageForEdit: thread("editor"),
    releaseQueuedMessageEditHold: thread("editor"),
    reorderQueuedMessage: thread("editor"),
    setQueuedMessageGroupBoundary: thread("editor"),
    promptHistory: thread("viewer"),
    deleteQueuedMessage: thread("editor"),
    stop: thread("editor"),
    compact: thread("editor"),
    clearContext: thread("editor"),
    cancelPlan: thread("editor"),
    clearGoal: thread("editor"),
    backgroundTasks: thread("viewer"),
    stopBackgroundTask: thread("editor"),
    open: thread("viewer"),
    paneAction: thread("viewer"),
    tabs: thread("viewer"),
    updateTabs: thread("viewer"),
    pin: thread("viewer"),
    unpin: thread("viewer"),
    regenerateTitle: thread("editor"),
    pinOrder: thread("viewer"),
    interactions: thread("viewer"),
    interaction: thread("viewer"),
    resolveInteraction: thread("editor"),
    respondToInteraction: thread("editor"),
    cancelInteraction: thread("editor"),
    archiveAll: thread("editor"),
    unarchive: thread("editor"),
    exportThread: thread("editor"),
    importThread: "owner",
    restoreEnvironment: thread("editor"),
    read: thread("viewer"),
    unread: thread("viewer"),
    timeline: thread("viewer"),
    context: thread("viewer"),
    headState: thread("viewer"),
    conversationOutline: thread("viewer"),
    timelineTurnSummaryDetails: thread("viewer"),
    output: thread("viewer"),
    events: thread("viewer"),
    message: thread("viewer"),
    eventWait: thread("viewer"),
    statusWait: thread("viewer"),
    defaultExecutionOptions: thread("viewer"),
    storageFiles: thread("viewer"),
    storageLocation: thread("viewer"),
    storageFile: thread("viewer"),
    hostFile: thread("editor"),
    storagePaths: thread("viewer"),
  },
  queue: { list: "view" },
  system: {
    setMachineEnvironmentVariable: "owner",
    deleteMachineEnvironmentVariable: "owner",
    machineEnvironment: "owner",
    replaceMachineEnvironment: "owner",
    attention: "view",
    mobileAppReleases: "anyone",
    quitStatus: "view",
    config: "anyone",
    aiServices: "anyone",
    setAiServiceSelection: "owner",
    testAiService: "owner",
    setupGuide: "anyone",
    recordTelemetryEvent: "anyone",
    generalSettings: "owner",
    keyboardSettings: "owner",
    experiments: "owner",
    appearance: "owner",
    uiPreferences: "own",
    updateUiPreference: "own",
    resetUiPreference: "own",
    themes: "anyone",
    resolveTheme: "anyone",
    reloadConfig: "owner",
    cliSkillsStatus: "owner",
    installCliSkills: "owner",
    executionOptions: "anyone",
    environmentProviders: "anyone",
    machineProviders: "anyone",
    providers: "anyone",
    providerCatalog: "anyone",
    providerEnabled: "owner",
    providerLogo: "anyone",
    providerStates: "anyone",
    usageLimits: "owner",
    voiceTranscription: "anyone",
    version: "anyone",
    appUpdate: "anyone",
    applyAppUpdate: "owner",
    acknowledgeAppUpdate: "owner",
    scheduleAppUpdate: "owner",
    cancelScheduledAppUpdate: "owner",
    setAppUpdateAuto: "owner",
    cliCommand: "owner",
    installCliCommand: "owner",
    removeCliCommand: "owner",
  },
};

/** Routes that plugins and marketplaces register by path. The rest is the owner's. */
const otherRoutes: Readonly<Record<string, RouteNeed>> = {
  "GET /plugins": "plugin",
  "GET /plugins/shell-summary": "plugin",
  "GET /plugins/contributions": "plugin",
  "GET /plugins/mentions/search": "plugin",
  "GET /plugins/rpc": "plugin",
  "GET /plugins/services": "plugin",
  "POST /plugins/services/call": "plugin",
  "POST /plugins/:id/rpc/:method": "plugin",
  "POST /plugins/:id/cli": "plugin",
  "GET /plugins/:id/settings": "plugin",
  "GET /skills-registry": "anyone",
  "GET /skills-registry/entry": "anyone",
  "POST /skills-registry/entries": "anyone",
  "GET /skills-registry/detail": "anyone",
  "GET /skills-registry/repository-stars": "anyone",
  "GET /plugin-app-assets/:hash/:file": "anyone",
  "GET /plugin-app-assets/:hash/chunks/:file": "anyone",
  "GET /plugins/:id/assets/icons/:file": "anyone",
  "GET /plugins/:id/assets/:file": "anyone",
};

function collect(
  routes: object,
  needs: object,
  into: Map<string, RouteNeed>,
): void {
  for (const [key, route] of Object.entries(routes) as [string, object][]) {
    const need = (needs as Record<string, RouteNeed>)[key]!;
    if ("path" in route && "method" in route)
      into.set(
        `${String(route.method).toUpperCase()} ${String(route.path)}`,
        need,
      );
    else collect(route, need as unknown as object, into);
  }
}

const needsByRoute = new Map<string, RouteNeed>(Object.entries(otherRoutes));
collect(publicApiRoutes, routeNeeds, needsByRoute);

/** `path` is the pattern of the route, without `/api/v1`. */
export function needOfRoute(method: string, path: string): RouteNeed {
  return needsByRoute.get(`${method} ${path}`) ?? "owner";
}
