import {
  machineEnvironmentSetSchema,
  machineEnvironmentDeleteSchema,
  type MachineEnvironmentSet,
  type MachineEnvironmentDelete,
  type ProjectMachineEnvironmentList,
  type MachineEnvironmentList,
} from "./api/machine-environment.js";
import {
  type DesktopQuitStatus,
  machineEnvironmentReplaceSchema,
  recordTelemetryEventRequestSchema,
  setAiServiceSelectionRequestSchema,
  systemProviderEnabledRequestSchema,
  testAiServiceRequestSchema,
  type MachineEnvironmentReplace,
  type RecordTelemetryEventRequest,
  type SetAiServiceSelectionRequest,
  type SystemAiServicesResponse,
  type SystemProviderCatalogEntry,
  type SystemProviderEnabledRequest,
  type TestAiServiceRequest,
  type TestAiServiceResponse,
  type SystemSetupGuideResponse,
} from "./api/system.js";
import {
  desktopBrowserBrokerProofRequestSchema,
  type DesktopBrowserBrokerProofRequest,
  type DesktopBrowserBrokerProof,
  desktopBrowserHostRequestSchema,
  desktopBrowserScopeSchema,
  desktopBrowserCreateRequestSchema,
  desktopBrowserAcquireRequestSchema,
  desktopBrowserLeaseRequestSchema,
  desktopBrowserTabRequestSchema,
  type ExperimentalDesktopBrowserHostRequest,
  type ExperimentalDesktopBrowserScope,
  type ExperimentalDesktopBrowserCreateInput,
  type ExperimentalDesktopBrowserAcquireInput,
  type ExperimentalDesktopBrowserLeaseRequest,
  type ExperimentalDesktopBrowserTabRequest,
  type ExperimentalDesktopBrowserInstances,
  type ExperimentalDesktopBrowserTabs,
  type ExperimentalDesktopBrowserCreated,
  type ExperimentalDesktopBrowserLease,
  type ExperimentalDesktopBrowserConnection,
  type ExperimentalDesktopBrowserCapture,
  desktopBrowserInstanceRequestSchema,
  desktopBrowserImportCookiesRequestSchema,
  type ExperimentalDesktopBrowserInstanceRequest,
  type ExperimentalDesktopBrowserImportCookiesInput,
  type ExperimentalDesktopBrowserImportSources,
  type ExperimentalDesktopBrowserImportOutcome,
} from "./api/desktop-browsers.js";
import type { Hono } from "hono";
import {
  type AppTheme,
  type AppThemeSelection,
  type AppSettings,
  type AppSettingsUpdate,
  type AppKeybindingOverrides,
  type Environment,
  type ExperimentUpdates,
  type ReportedExperiments,
  type Host,
  type PendingInteraction,
  type ProjectExecutionDefaults,
  type ProjectSource,
  type ProjectSourceFolder,
  type ResolvedThreadExecutionOptions,
  type ThreadEventRow,
  type ThreadQueuedMessage,
  type ThreadStatus,
  appSettingsUpdateSchema,
  appKeybindingOverridesSchema,
  appThemeSelectionSchema,
  experimentUpdatesSchema,
} from "@bb/domain";
import type { ProviderUsageResponse } from "@bb/host-daemon-contract";
import {
  binaryResponse,
  defineRoute,
  formRequest,
  jsonRequest,
  jsonResponse,
  noRequest,
  optionalQueryRequest,
  queryRequest,
  textResponse,
  type ApiSchemaFromRouteDescriptors,
  type EmptyInput,
} from "@bb/hono-typed-routes";
import type {
  PathId,
  PathProjectId,
  PathIdAndFilePath,
  PathIdAndJobId,
  PathIdHostAndFilePath,
  PathIdRefAndFilePath,
  PathThreadAndQueuedMessage,
  PathTerminal,
} from "./common.js";
import {
  type CloseTerminalRequest,
  type CommandListResponse,
  type CopyProjectAttachmentsRequest,
  type CreateHostJoinCodeRequest,
  type CreateHostJoinCodeResponse,
  type CreateMachineRequest,
  type CreateTerminalRequest,
  type CreateProjectRequest,
  type CreateProjectSourceRequest,
  type CreateProjectSourceFolderRequest,
  type UpdateProjectSourceFolderRequest,
  type CreateQueuedMessageRequest,
  type CreateThreadSectionRequest,
  type CreateThreadRequest,
  type EditMessageRequest,
  type EditMessageResponse,
  type ForkThreadRequest,
  type RestartTerminalRequest,
  type DeleteThreadSectionRequest,
  type DeleteThreadRequest,
  type EnvironmentActionApiError,
  type EnvironmentActionRequest,
  type EnvironmentActionResponse,
  type EnvironmentArchiveThreadsResponse,
  type EnvironmentPathsQuery,
  type EnvironmentReposResponse,
  type HostDirectoryListing,
  type HostDirectoryQuery,
  type HostDiscoveredReposResponse,
  type HostEnrollmentCommandResponse,
  type HostReconnectResponse,
  type HostListQuery,
  type HostGetQuery,
  type HostDeleteQuery,
  type HostProviderCliStatusQuery,
  type EnvironmentCleanupQuery,
  type HostRemovalResponse,
  type OperationResponse,
  type HostCloneDefaultPathQuery,
  type HostCloneDefaultPathResponse,
  type HostFileListRequest,
  type HostFileListResponse,
  type HostFileReadRequest,
  type HostFileReadResponse,
  type HostFileWriteRequest,
  type HostFileWriteResponse,
  type HostMkdirRequest,
  type HostMovePathRequest,
  type HostPathListRequest,
  type HostPathListResponse,
  type HostRemovePathRequest,
  type CreateFilePreviewRequest,
  type CreateFilePreviewResponse,
  type HostPickFolderRequest,
  type HostPickFolderResponse,
  type HostPathsExistRequest,
  type HostPathsExistResponse,
  type HostProviderCliInstallEvent,
  type HostProviderCliInstallJobListResponse,
  type HostProviderCliInstallJobResponse,
  type HostProviderCliInstallRequest,
  type HostProviderCliStatusResponse,
  type HostRetryUpdateResponse,
  type ProjectAttachmentContentQuery,
  type ProjectAttachmentUploadForm,
  type ProjectBranchesQuery,
  type ProjectBranchesResponse,
  type ProjectCommandsQuery,
  type ProjectDefaultExecutionOptionsQuery,
  type ProjectNewThreadExecutionQuery,
  type NewThreadExecution,
  type ProjectFilesQuery,
  type ProjectListQuery,
  type ProjectPathsQuery,
  type ProjectResponse,
  type ProjectSkillsQuery,
  type DeleteSkillRequest,
  type SkillListResponse,
  type ProjectSkillContentQuery,
  type ProjectSkillFilesQuery,
  type SkillContentResponse,
  type SkillFilesResponse,
  type UpdateSkillRequest,
  type ProjectWithThreadsResponse,
  type PromptHistoryQuery,
  type PromptHistoryResponse,
  type PromptHistoryListQuery,
  type PromptHistoryListResponse,
  type ReorderPinnedThreadRequest,
  type ReorderProjectRequest,
  type ReorderQueuedMessageRequest,
  type QueuedMessageEditHoldResponse,
  type ResolvePendingInteractionRequest,
  type ResolveThreadMentionsRequest,
  type ResolveThreadMentionsResponse,
  type RespondPluginInteractionRequest,
  type SendMessageRequest,
  type RetryTurnRequest,
  type RetryTurnResponse,
  type SendMessageResponse,
  type SetQueuedMessageGroupBoundaryRequest,
  type SendQueuedMessageRequest,
  type SendQueuedMessageResponse,
  type SidebarBootstrapQuery,
  type SidebarBootstrapResponse,
  type SidebarThreadPageQuery,
  type SidebarThreadPageResponse,
  type SystemAttentionResponse,
  type SystemConfigReloadResponse,
  type SystemConfigResponse,
  type SystemMobileAppReleasesResponse,
  type SystemCliSkillsStatusQuery,
  type SystemCliSkillsStatusResponse,
  type SystemInstallCliSkillsRequest,
  type SystemInstallCliSkillsResponse,
  type SystemExecutionOptionsQuery,
  type SystemExecutionOptionsResponse,
  type SystemEnvironmentProvidersQuery,
  type SystemEnvironmentProvidersResponse,
  type SystemMachineProvidersResponse,
  type SystemProviderInfo,
  type SystemProvidersQuery,
  type SystemProviderStatesQuery,
  type SystemProviderStatesResponse,
  type SystemUsageLimitsQuery,
  type SystemAppUpdateAcknowledgeRequest,
  type SystemAppUpdateAutoRequest,
  type SystemAppUpdateApplyRequest,
  type SystemAppUpdateQuery,
  type SystemAppUpdateStatus,
  type SystemCliCommandStatus,
  type SystemVersionQuery,
  type SystemVersionResponse,
  type SystemVoiceTranscriptionForm,
  type SystemVoiceTranscriptionResponse,
  type TerminalListResponse,
  type ThemeCatalogResponse,
  type TerminalSession,
  type TerminalInputRequest,
  type TerminalListQuery,
  type TerminalOutputQuery,
  type TerminalOutputResponse,
  type TerminalResizeRequest,
  type ThreadArchiveAllResponse,
  type ThreadImportForm,
  type ThreadImportResponse,
  type ThreadChildSummaryResponse,
  type ThreadEventWaitQuery,
  type ThreadStatusWaitQuery,
  type ThreadEventsQuery,
  type ThreadMessageQuery,
  type ThreadMessageResponse,
  type ThreadSectionMutationResponse,
  type ThreadSectionResponse,
  type ThreadGetQuery,
  type ThreadCountQuery,
  type ThreadCountResponse,
  type ThreadListQuery,
  type ThreadListResponse,
  type ThreadConversationOutlineQuery,
  type ThreadConversationOutlineResponse,
  type ThreadOpenRequest,
  type ThreadOpenResponse,
  type ThreadPaneActionRequest,
  type ThreadPaneActionResponse,
  type ThreadPendingInteractionsResponse,
  type ThreadRunningResponse,
  type QueuedMessageListQuery,
  type ThreadQueuedMessageListResponse,
  type ThreadResponse,
  type PluginThreadMetadataListRequest,
  type PluginThreadMetadataListResponse,
  type ThreadAncestorsListRequest,
  type ThreadAncestorsListResponse,
  type ThreadDescendantsListRequest,
  type ThreadDescendantsListResponse,
  type ThreadCascadeListRequest,
  type ThreadCascadeListResponse,
  type ThreadPluginMetadataQuery,
  type ThreadPluginMetadataResponse,
  type ThreadSearchQuery,
  type ThreadSearchResponse,
  type ThreadStorageFileListResponse,
  type ThreadStorageFilesQuery,
  type ThreadStorageLocationResponse,
  type ThreadStoragePathListResponse,
  type ThreadStoragePathsQuery,
  type ThreadTimelineQuery,
  type ThreadTimelineReadResponse,
  type ThreadContextResponse,
  type ThreadHeadStateResponse,
  type ThreadWithIncludesResponse,
  type TimelineTurnSummaryDetailsQuery,
  type TimelineTurnSummaryDetailsResponse,
  type ListEnvironmentsQuery,
  type CreateEnvironmentRequest,
  type UpdateEnvironmentRequest,
  type UpdateThreadSectionRequest,
  type UpdateTerminalRequest,
  type UpdateHostRequest,
  type UpdateHostPermissionCeilingRequest,
  type UpdateProjectRequest,
  type UpdateProjectSourceRequest,
  type UpdateThreadPluginMetadataRequest,
  type UpdateThreadRequest,
  type UpdateQueuedMessageRequest,
  type UploadedPromptAttachment,
  type WorkspaceFileListResponse,
  type WorkspaceSearchPathListResponse,
  closeTerminalRequestSchema,
  copyProjectAttachmentsRequestSchema,
  createFilePreviewRequestSchema,
  createThreadSectionRequestSchema,
  deleteThreadSectionRequestSchema,
  createTerminalRequestSchema,
  restartTerminalRequestSchema,
  createProjectRequestSchema,
  createHostJoinCodeRequestSchema,
  createMachineRequestSchema,
  createProjectSourceRequestSchema,
  createProjectSourceFolderRequestSchema,
  updateProjectSourceFolderRequestSchema,
  createQueuedMessageRequestSchema,
  queuedMessageListQuerySchema,
  updateQueuedMessageRequestSchema,
  createThreadRequestSchema,
  forkThreadRequestSchema,
  updateThreadPluginMetadataRequestSchema,
  pluginThreadMetadataListRequestSchema,
  threadAncestorsListRequestSchema,
  threadDescendantsListRequestSchema,
  threadCascadeListRequestSchema,
  threadPluginMetadataQuerySchema,
  deleteThreadRequestSchema,
  environmentActionRequestSchema,
  environmentPathsQuerySchema,
  hostDirectoryQuerySchema,
  hostListQuerySchema,
  hostGetQuerySchema,
  hostDeleteQuerySchema,
  hostProviderCliStatusQuerySchema,
  environmentCleanupQuerySchema,
  hostCloneDefaultPathQuerySchema,
  hostFileListRequestSchema,
  hostFileReadRequestSchema,
  hostFileWriteRequestSchema,
  hostMkdirRequestSchema,
  hostMovePathRequestSchema,
  hostPathListRequestSchema,
  hostRemovePathRequestSchema,
  hostPickFolderRequestSchema,
  hostPathsExistRequestSchema,
  hostProviderCliInstallRequestSchema,
  projectAttachmentContentQuerySchema,
  projectBranchesQuerySchema,
  projectCommandsQuerySchema,
  projectDefaultExecutionOptionsQuerySchema,
  projectNewThreadExecutionQuerySchema,
  projectFilesQuerySchema,
  projectListQuerySchema,
  projectPathsQuerySchema,
  projectSkillsQuerySchema,
  deleteSkillRequestSchema,
  projectSkillContentQuerySchema,
  projectSkillFilesQuerySchema,
  updateSkillRequestSchema,
  promptHistoryQuerySchema,
  promptHistoryListQuerySchema,
  reorderPinnedThreadRequestSchema,
  reorderProjectRequestSchema,
  reorderQueuedMessageRequestSchema,
  resolvePendingInteractionRequestSchema,
  resolveThreadMentionsRequestSchema,
  respondPluginInteractionRequestSchema,
  retryTurnRequestSchema,
  sendMessageRequestSchema,
  editMessageRequestSchema,
  setQueuedMessageGroupBoundaryRequestSchema,
  sendQueuedMessageRequestSchema,
  systemExecutionOptionsQuerySchema,
  systemEnvironmentProvidersQuerySchema,
  systemProvidersQuerySchema,
  systemProviderStatesQuerySchema,
  systemUsageLimitsQuerySchema,
  systemVersionQuerySchema,
  systemAppUpdateAcknowledgeRequestSchema,
  systemAppUpdateAutoRequestSchema,
  systemAppUpdateApplyRequestSchema,
  systemAppUpdateQuerySchema,
  threadEventWaitQuerySchema,
  threadStatusWaitQuerySchema,
  threadEventsQuerySchema,
  threadMessageQuerySchema,
  threadGetQuerySchema,
  threadCountQuerySchema,
  threadListQuerySchema,
  sidebarBootstrapQuerySchema,
  sidebarThreadPageQuerySchema,
  threadOpenRequestSchema,
  threadPaneActionRequestSchema,
  threadSearchQuerySchema,
  threadStorageFilesQuerySchema,
  threadStoragePathsQuerySchema,
  terminalInputRequestSchema,
  terminalListQuerySchema,
  terminalOutputQuerySchema,
  terminalResizeRequestSchema,
  threadTimelineQuerySchema,
  systemCliSkillsStatusQuerySchema,
  systemInstallCliSkillsRequestSchema,
  threadConversationOutlineQuerySchema,
  timelineTurnSummaryDetailsQuerySchema,
  listEnvironmentsQuerySchema,
  createEnvironmentRequestSchema,
  updateEnvironmentRequestSchema,
  updateHostRequestSchema,
  updateHostPermissionCeilingRequestSchema,
  updateThreadSectionRequestSchema,
  updateTerminalRequestSchema,
  updateProjectRequestSchema,
  updateProjectSourceRequestSchema,
  updateThreadRequestSchema,
} from "./api-types.js";
import {
  type ThreadTabsWireResponse,
  type UpdateThreadTabsRequest,
  updateThreadTabsRequestSchema,
} from "./api/thread-tabs.js";
import {
  attachThreadEnvironmentRequestSchema,
  type AttachThreadEnvironmentRequest,
  type ThreadEnvironmentLinksResponse,
} from "./api/thread-environments.js";
import {
  serverMoveCheckRequestSchema,
  serverMoveStartRequestSchema,
  type DeleteOldServerCopyResponse,
  type OldServerCopyDeleteJobResponse,
  type ServerMoveCheckRequest,
  type ServerMoveCheckResponse,
  type ServerMoveStartRequest,
  type ServerMoveStatus,
  type ServerMoveStatusResponse,
} from "./api/server-move.js";
import type {
  ServerSweepFailuresResponse,
  ServerSweepRetryResponse,
} from "./api/server-sweeps.js";
import {
  createLocalSessionRequestSchema,
  redeemAccessPairingRequestSchema,
  setRequireSignInRequestSchema,
  type SetRequireSignInRequest,
  type SetRequireSignInResponse,
  type CreateLocalSessionRequest,
  type RenewAccessTokenResponse,
  type SessionCookieResponse,
  type WebsocketTicketResponse,
  type AccessCredentialListResponse,
  type AccessPairing,
  type AccessSessionResponse,
  type AccessSignOutResponse,
  type RedeemAccessPairingRequest,
  type RedeemAccessPairingResponse,
  type RevokeAccessCredentialResponse,
} from "./api/access.js";
import {
  accessLogQuerySchema,
  createInviteRequestSchema,
  joinRequestSchema,
  previewInviteRequestSchema,
  renamePersonRequestSchema,
  setPersonRoleRequestSchema,
  setPlacePrivateRequestSchema,
  setThreadMachinesRequestSchema,
  setPluginAudienceRequestSchema,
  sharedPlaceSchema,
  shareMachineRequestSchema,
  writePeopleNoteRequestSchema,
  type AccessLogQuery,
  type AccessLogResponse,
  type CreateInviteRequest,
  type CreateInviteResponse,
  type CurrentPersonResponse,
  type InviteListResponse,
  type InvitePreview,
  type JoinRequest,
  type JoinResponse,
  type PeopleResponse,
  type Person,
  type PlaceAccessResponse,
  type OpenQuestionsResponse,
  type PresenceResponse,
  type SharedThingsResponse,
  type PreviewInviteRequest,
  type RenamePersonRequest,
  type SetPersonRoleRequest,
  type SetPlacePrivateRequest,
  type SetThreadMachinesRequest,
  type SetPluginAudienceRequest,
  type SharedPlace,
  type ShareMachineRequest,
  type WritePeopleNoteRequest,
} from "./api/people.js";
import {
  updateUiPreferenceRequestSchema,
  type PathUiPreferenceKey,
  type UiPreferenceResponse,
  type UiPreferencesResponse,
  type UpdateUiPreferenceRequest,
} from "./api/ui-preferences.js";
import type { ApiError } from "./errors.js";
import type { ThreadBackgroundTasksResponse } from "./api/thread-background-tasks.js";

type PathProjectSourceId = { param: { id: string; sourceId: string } };
type PathProjectSourceFolderId = {
  param: { id: string; sourceId: string; folderId: string };
};
type PathThreadMessage = { param: { id: string; seq: string } };
type PathThreadInteractionId = {
  param: { id: string; interactionId: string };
};
type PathThreadBackgroundTaskId = {
  param: { id: string; itemId: string };
};
type PathThreadEnvironmentId = {
  param: { id: string; environmentId: string };
};

export const publicApiRoutes = {
  access: {
    session: defineRoute({
      path: "/access/session",
      method: "get",
      request: noRequest(),
      response: jsonResponse<AccessSessionResponse>(),
    }),
    createPairing: defineRoute({
      path: "/access/pairings",
      method: "post",
      request: noRequest(),
      response: jsonResponse<AccessPairing>(),
    }),
    redeemPairing: defineRoute({
      path: "/access/pairings/redeem",
      method: "post",
      request: jsonRequest<EmptyInput, RedeemAccessPairingRequest>(
        redeemAccessPairingRequestSchema,
      ),
      response: jsonResponse<RedeemAccessPairingResponse>(),
    }),
    listCredentials: defineRoute({
      path: "/access/credentials",
      method: "get",
      request: noRequest(),
      response: jsonResponse<AccessCredentialListResponse>(),
    }),
    revokeCredential: defineRoute({
      path: "/access/credentials/:id",
      method: "delete",
      request: noRequest<PathId>(),
      response: jsonResponse<RevokeAccessCredentialResponse>(),
    }),
    signOut: defineRoute({
      path: "/access/sign-out",
      method: "post",
      request: noRequest(),
      response: jsonResponse<AccessSignOutResponse>(),
    }),
    renewToken: defineRoute({
      path: "/access/token",
      method: "post",
      request: noRequest(),
      response: jsonResponse<RenewAccessTokenResponse>(),
    }),
    createLocalSession: defineRoute({
      path: "/access/local-sessions",
      method: "post",
      request: jsonRequest<EmptyInput, CreateLocalSessionRequest>(
        createLocalSessionRequestSchema,
      ),
      response: jsonResponse<SessionCookieResponse>(),
    }),
    createDeviceBrowserSession: defineRoute({
      path: "/access/device-browser-sessions",
      method: "post",
      request: noRequest(),
      response: jsonResponse<SessionCookieResponse>(),
    }),
    createWebsocketTicket: defineRoute({
      path: "/access/websocket-tickets",
      method: "post",
      request: noRequest(),
      response: jsonResponse<WebsocketTicketResponse>(),
    }),
    setRequireSignIn: defineRoute({
      path: "/access/require-sign-in",
      method: "put",
      request: jsonRequest<EmptyInput, SetRequireSignInRequest>(
        setRequireSignInRequestSchema,
      ),
      response: jsonResponse<SetRequireSignInResponse>(),
    }),
  },
  people: {
    list: defineRoute({
      path: "/people",
      method: "get",
      request: noRequest(),
      response: jsonResponse<PeopleResponse>(),
    }),
    me: defineRoute({
      path: "/people/me",
      method: "get",
      request: noRequest(),
      response: jsonResponse<CurrentPersonResponse>(),
    }),
    rename: defineRoute({
      path: "/people/:id",
      method: "patch",
      request: jsonRequest<PathId, RenamePersonRequest>(
        renamePersonRequestSchema,
      ),
      response: jsonResponse<Person>(),
    }),
    remove: defineRoute({
      path: "/people/:id",
      method: "delete",
      request: noRequest<PathId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    access: defineRoute({
      path: "/people/access",
      method: "get",
      request: queryRequest<EmptyInput, SharedPlace>(sharedPlaceSchema),
      response: jsonResponse<PlaceAccessResponse>(),
    }),
    setRole: defineRoute({
      path: "/people/access",
      method: "put",
      request: jsonRequest<EmptyInput, SetPersonRoleRequest>(
        setPersonRoleRequestSchema,
      ),
      response: jsonResponse<PlaceAccessResponse>(),
    }),
    setPrivate: defineRoute({
      path: "/people/private",
      method: "put",
      request: jsonRequest<EmptyInput, SetPlacePrivateRequest>(
        setPlacePrivateRequestSchema,
      ),
      response: jsonResponse<PlaceAccessResponse>(),
    }),
    setMachines: defineRoute({
      path: "/people/machines",
      method: "put",
      request: jsonRequest<EmptyInput, SetThreadMachinesRequest>(
        setThreadMachinesRequestSchema,
      ),
      response: jsonResponse<PlaceAccessResponse>(),
    }),
    listInvites: defineRoute({
      path: "/people/invites",
      method: "get",
      request: noRequest(),
      response: jsonResponse<InviteListResponse>(),
    }),
    createInvite: defineRoute({
      path: "/people/invites",
      method: "post",
      request: jsonRequest<EmptyInput, CreateInviteRequest>(
        createInviteRequestSchema,
      ),
      response: jsonResponse<CreateInviteResponse>(),
    }),
    revokeInvite: defineRoute({
      path: "/people/invites/:id",
      method: "delete",
      request: noRequest<PathId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    previewInvite: defineRoute({
      path: "/people/join/preview",
      method: "post",
      request: jsonRequest<EmptyInput, PreviewInviteRequest>(
        previewInviteRequestSchema,
      ),
      response: jsonResponse<InvitePreview>(),
    }),
    join: defineRoute({
      path: "/people/join",
      method: "post",
      request: jsonRequest<EmptyInput, JoinRequest>(joinRequestSchema),
      response: jsonResponse<JoinResponse>(),
    }),
    log: defineRoute({
      path: "/people/log",
      method: "get",
      request: queryRequest<EmptyInput, AccessLogQuery>(accessLogQuerySchema),
      response: jsonResponse<AccessLogResponse>(),
    }),
    presence: defineRoute({
      path: "/people/presence",
      method: "get",
      request: noRequest(),
      response: jsonResponse<PresenceResponse>(),
    }),
    questions: defineRoute({
      path: "/people/questions",
      method: "get",
      request: noRequest(),
      response: jsonResponse<OpenQuestionsResponse>(),
    }),
    shared: defineRoute({
      path: "/people/shared",
      method: "get",
      request: noRequest(),
      response: jsonResponse<SharedThingsResponse>(),
    }),
    shareMachine: defineRoute({
      path: "/people/machines/:id",
      method: "put",
      request: jsonRequest<PathId, ShareMachineRequest>(
        shareMachineRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    writeNote: defineRoute({
      path: "/people/notes",
      method: "post",
      request: jsonRequest<EmptyInput, WritePeopleNoteRequest>(
        writePeopleNoteRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    setPluginAudience: defineRoute({
      path: "/people/plugins/:id",
      method: "put",
      request: jsonRequest<PathId, SetPluginAudienceRequest>(
        setPluginAudienceRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
  },
  promptHistory: {
    list: defineRoute({
      path: "/prompt-history",
      method: "get",
      request: queryRequest<EmptyInput, PromptHistoryListQuery>(
        promptHistoryListQuerySchema,
      ),
      response: jsonResponse<PromptHistoryListResponse>(),
    }),
  },
  projects: {
    machineEnvironment: defineRoute({
      path: "/projects/:id/machine-environment",
      method: "get",
      request: noRequest<PathProjectId>(),
      response: jsonResponse<ProjectMachineEnvironmentList>(),
    }),
    replaceMachineEnvironment: defineRoute({
      path: "/projects/:id/machine-environment",
      method: "put",
      request: jsonRequest<PathProjectId, MachineEnvironmentReplace>(
        machineEnvironmentReplaceSchema,
      ),
      response: jsonResponse<ProjectMachineEnvironmentList>(),
    }),
    setMachineEnvironmentVariable: defineRoute({
      path: "/projects/:id/machine-environment",
      method: "post",
      request: jsonRequest<PathProjectId, MachineEnvironmentSet>(
        machineEnvironmentSetSchema,
      ),
      response: jsonResponse<ProjectMachineEnvironmentList>(),
    }),
    deleteMachineEnvironmentVariable: defineRoute({
      path: "/projects/:id/machine-environment",
      method: "delete",
      request: jsonRequest<PathProjectId, MachineEnvironmentDelete>(
        machineEnvironmentDeleteSchema,
      ),
      response: jsonResponse<ProjectMachineEnvironmentList>(),
    }),

    list: defineRoute({
      path: "/projects",
      method: "get",
      request: optionalQueryRequest<EmptyInput, ProjectListQuery>(
        projectListQuerySchema,
      ),
      response: jsonResponse<
        ProjectResponse[] | ProjectWithThreadsResponse[]
      >(),
    }),
    create: defineRoute({
      path: "/projects",
      method: "post",
      request: jsonRequest<EmptyInput, CreateProjectRequest>(
        createProjectRequestSchema,
      ),
      response: jsonResponse<ProjectResponse>({ status: 201 }),
    }),
    sidebarBootstrap: defineRoute({
      path: "/sidebar-bootstrap",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SidebarBootstrapQuery>(
        sidebarBootstrapQuerySchema,
      ),
      response: jsonResponse<SidebarBootstrapResponse>(),
    }),
    get: defineRoute({
      path: "/projects/:id",
      method: "get",
      request: noRequest<PathProjectId>(),
      response: jsonResponse<ProjectResponse>(),
    }),
    update: defineRoute({
      path: "/projects/:id",
      method: "patch",
      request: jsonRequest<PathProjectId, UpdateProjectRequest>(
        updateProjectRequestSchema,
      ),
      response: jsonResponse<ProjectResponse>(),
    }),
    delete: defineRoute({
      path: "/projects/:id",
      method: "delete",
      request: noRequest<PathProjectId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    reorder: defineRoute({
      path: "/projects/:id/order",
      method: "patch",
      request: jsonRequest<PathProjectId, ReorderProjectRequest>(
        reorderProjectRequestSchema,
      ),
      response: jsonResponse<ProjectResponse[]>(),
    }),
    defaultExecutionOptions: defineRoute({
      path: "/projects/:id/default-execution-options",
      method: "get",
      request: queryRequest<PathProjectId, ProjectDefaultExecutionOptionsQuery>(
        projectDefaultExecutionOptionsQuerySchema,
      ),
      response: jsonResponse<ProjectExecutionDefaults | null>(),
    }),
    newThreadExecution: defineRoute({
      path: "/projects/:id/new-thread-execution",
      method: "get",
      request: optionalQueryRequest<
        PathProjectId,
        ProjectNewThreadExecutionQuery
      >(projectNewThreadExecutionQuerySchema),
      response: jsonResponse<NewThreadExecution>(),
    }),
    promptHistory: defineRoute({
      path: "/projects/:id/prompt-history",
      method: "get",
      request: optionalQueryRequest<PathProjectId, PromptHistoryQuery>(
        promptHistoryQuerySchema,
      ),
      response: jsonResponse<PromptHistoryResponse>(),
    }),
    createSource: defineRoute({
      path: "/projects/:id/sources",
      method: "post",
      request: jsonRequest<PathProjectId, CreateProjectSourceRequest>(
        createProjectSourceRequestSchema,
      ),
      response: jsonResponse<ProjectSource>({ status: 201 }),
    }),
    updateSource: defineRoute({
      path: "/projects/:id/sources/:sourceId",
      method: "patch",
      request: jsonRequest<PathProjectSourceId, UpdateProjectSourceRequest>(
        updateProjectSourceRequestSchema,
      ),
      response: jsonResponse<ProjectSource>(),
    }),
    deleteSource: defineRoute({
      path: "/projects/:id/sources/:sourceId",
      method: "delete",
      request: noRequest<PathProjectSourceId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    listSourceFolders: defineRoute({
      path: "/projects/:id/sources/:sourceId/folders",
      method: "get",
      request: noRequest<PathProjectSourceId>(),
      response: jsonResponse<ProjectSourceFolder[]>(),
    }),
    addSourceFolder: defineRoute({
      path: "/projects/:id/sources/:sourceId/folders",
      method: "post",
      request: jsonRequest<
        PathProjectSourceId,
        CreateProjectSourceFolderRequest
      >(createProjectSourceFolderRequestSchema),
      response: jsonResponse<ProjectSourceFolder>({ status: 201 }),
    }),
    updateSourceFolder: defineRoute({
      path: "/projects/:id/sources/:sourceId/folders/:folderId",
      method: "patch",
      request: jsonRequest<
        PathProjectSourceFolderId,
        UpdateProjectSourceFolderRequest
      >(updateProjectSourceFolderRequestSchema),
      response: jsonResponse<ProjectSourceFolder>(),
    }),
    removeSourceFolder: defineRoute({
      path: "/projects/:id/sources/:sourceId/folders/:folderId",
      method: "delete",
      request: noRequest<PathProjectSourceFolderId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    files: defineRoute({
      path: "/projects/:id/files",
      method: "get",
      request: queryRequest<PathProjectId, ProjectFilesQuery>(
        projectFilesQuerySchema,
      ),
      response: jsonResponse<WorkspaceFileListResponse>(),
    }),
    file: defineRoute({
      path: "/projects/:id/files/:filePath{.+}",
      method: "get",
      request: noRequest<PathIdAndFilePath>(),
      response: binaryResponse<Uint8Array>(),
    }),
    hostFile: defineRoute({
      path: "/projects/:id/hosts/:hostId/files/:filePath{.+}",
      method: "get",
      request: noRequest<PathIdHostAndFilePath>(),
      response: binaryResponse<Uint8Array>(),
    }),
    paths: defineRoute({
      path: "/projects/:id/paths",
      method: "get",
      request: queryRequest<PathProjectId, ProjectPathsQuery>(
        projectPathsQuerySchema,
      ),
      response: jsonResponse<WorkspaceSearchPathListResponse>(),
    }),
    commands: defineRoute({
      path: "/projects/:id/commands",
      method: "get",
      request: queryRequest<PathProjectId, ProjectCommandsQuery>(
        projectCommandsQuerySchema,
      ),
      response: jsonResponse<CommandListResponse>(),
    }),
    skills: defineRoute({
      path: "/projects/:id/skills",
      method: "get",
      request: queryRequest<PathProjectId, ProjectSkillsQuery>(
        projectSkillsQuerySchema,
      ),
      response: jsonResponse<SkillListResponse>(),
    }),
    deleteSkill: defineRoute({
      path: "/projects/:id/skills",
      method: "delete",
      request: jsonRequest<PathProjectId, DeleteSkillRequest>(
        deleteSkillRequestSchema,
      ),
      response: jsonResponse<{ deletedPath: string }>(),
    }),
    skillContent: defineRoute({
      path: "/projects/:id/skills/content",
      method: "get",
      request: queryRequest<PathProjectId, ProjectSkillContentQuery>(
        projectSkillContentQuerySchema,
      ),
      response: jsonResponse<SkillContentResponse>(),
    }),
    skillFiles: defineRoute({
      path: "/projects/:id/skills/files",
      method: "get",
      request: queryRequest<PathProjectId, ProjectSkillFilesQuery>(
        projectSkillFilesQuerySchema,
      ),
      response: jsonResponse<SkillFilesResponse>(),
    }),
    updateSkill: defineRoute({
      path: "/projects/:id/skills/content",
      method: "patch",
      request: jsonRequest<PathProjectId, UpdateSkillRequest>(
        updateSkillRequestSchema,
      ),
      response: jsonResponse<{ filePath: string; revision: string }>(),
    }),
    branches: defineRoute({
      path: "/projects/:id/branches",
      method: "get",
      request: queryRequest<PathProjectId, ProjectBranchesQuery>(
        projectBranchesQuerySchema,
      ),
      response: jsonResponse<ProjectBranchesResponse>(),
    }),
    branchOptions: defineRoute({
      path: "/projects/:id/branch-options",
      method: "get",
      request: queryRequest<PathProjectId, ProjectBranchesQuery>(
        projectBranchesQuerySchema,
      ),
      response: jsonResponse<ProjectBranchesResponse>(),
    }),
    uploadAttachment: defineRoute({
      path: "/projects/:id/attachments",
      method: "post",
      request: formRequest<PathProjectId, ProjectAttachmentUploadForm>(),
      response: jsonResponse<UploadedPromptAttachment>({ status: 201 }),
    }),
    copyAttachments: defineRoute({
      path: "/projects/:id/attachments/copy",
      method: "post",
      request: jsonRequest<PathProjectId, CopyProjectAttachmentsRequest>(
        copyProjectAttachmentsRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    attachmentContent: defineRoute({
      path: "/projects/:id/attachments/content",
      method: "get",
      request: queryRequest<PathProjectId, ProjectAttachmentContentQuery>(
        projectAttachmentContentQuerySchema,
      ),
      response: binaryResponse<Uint8Array>(),
    }),
  },

  files: {
    read: defineRoute({
      path: "/files/read",
      method: "post",
      request: jsonRequest<EmptyInput, HostFileReadRequest>(
        hostFileReadRequestSchema,
      ),
      response: jsonResponse<HostFileReadResponse>(),
    }),
    write: defineRoute({
      path: "/files/write",
      method: "post",
      request: jsonRequest<EmptyInput, HostFileWriteRequest>(
        hostFileWriteRequestSchema,
      ),
      response: jsonResponse<HostFileWriteResponse>(),
    }),
    list: defineRoute({
      path: "/files/list",
      method: "post",
      request: jsonRequest<EmptyInput, HostFileListRequest>(
        hostFileListRequestSchema,
      ),
      response: jsonResponse<HostFileListResponse>(),
    }),
    listPaths: defineRoute({
      path: "/files/paths",
      method: "post",
      request: jsonRequest<EmptyInput, HostPathListRequest>(
        hostPathListRequestSchema,
      ),
      response: jsonResponse<HostPathListResponse>(),
    }),
    mkdir: defineRoute({
      path: "/files/mkdir",
      method: "post",
      request: jsonRequest<EmptyInput, HostMkdirRequest>(
        hostMkdirRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    move: defineRoute({
      path: "/files/move",
      method: "post",
      request: jsonRequest<EmptyInput, HostMovePathRequest>(
        hostMovePathRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    remove: defineRoute({
      path: "/files/remove",
      method: "post",
      request: jsonRequest<EmptyInput, HostRemovePathRequest>(
        hostRemovePathRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    createPreview: defineRoute({
      path: "/files/previews",
      method: "post",
      request: jsonRequest<EmptyInput, CreateFilePreviewRequest>(
        createFilePreviewRequestSchema,
      ),
      response: jsonResponse<CreateFilePreviewResponse>(),
    }),
  },

  filePreviews: {
    content: defineRoute({
      path: "/file-previews/:id/:filePath{.+}",
      method: "get",
      request: noRequest<PathIdAndFilePath>(),
      response: binaryResponse<Uint8Array>(),
    }),
  },

  desktopBrowsers: {
    brokerProof: defineRoute({
      path: "/desktop-browsers/broker-proof",
      method: "post",
      request: jsonRequest<{}, DesktopBrowserBrokerProofRequest>(
        desktopBrowserBrokerProofRequestSchema,
      ),
      response: jsonResponse<DesktopBrowserBrokerProof>(),
    }),
    listInstances: defineRoute({
      path: "/desktop-browsers/instances",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserHostRequest>(
        desktopBrowserHostRequestSchema,
      ),
      response: jsonResponse<ExperimentalDesktopBrowserInstances>(),
    }),
    listTabs: defineRoute({
      path: "/desktop-browsers/tabs",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserScope>(
        desktopBrowserScopeSchema,
      ),
      response: jsonResponse<ExperimentalDesktopBrowserTabs>(),
    }),
    createTab: defineRoute({
      path: "/desktop-browsers/create",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserCreateInput>(
        desktopBrowserCreateRequestSchema,
      ),
      response: jsonResponse<ExperimentalDesktopBrowserCreated>(),
    }),
    acquireControl: defineRoute({
      path: "/desktop-browsers/acquire",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserAcquireInput>(
        desktopBrowserAcquireRequestSchema,
      ),
      response: jsonResponse<ExperimentalDesktopBrowserLease>(),
    }),
    openConnection: defineRoute({
      path: "/desktop-browsers/connection",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserLeaseRequest>(
        desktopBrowserLeaseRequestSchema,
      ),
      response: jsonResponse<ExperimentalDesktopBrowserConnection>(),
    }),
    releaseControl: defineRoute({
      path: "/desktop-browsers/release",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserLeaseRequest>(
        desktopBrowserLeaseRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    closeTab: defineRoute({
      path: "/desktop-browsers/close",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserTabRequest>(
        desktopBrowserTabRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    revealTab: defineRoute({
      path: "/desktop-browsers/reveal",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserTabRequest>(
        desktopBrowserTabRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    captureTab: defineRoute({
      path: "/desktop-browsers/capture",
      method: "post",
      request: jsonRequest<EmptyInput, ExperimentalDesktopBrowserTabRequest>(
        desktopBrowserTabRequestSchema,
      ),
      response: jsonResponse<ExperimentalDesktopBrowserCapture>(),
    }),
    listImportSources: defineRoute({
      path: "/desktop-browsers/import-sources",
      method: "post",
      request: jsonRequest<
        EmptyInput,
        ExperimentalDesktopBrowserInstanceRequest
      >(desktopBrowserInstanceRequestSchema),
      response: jsonResponse<ExperimentalDesktopBrowserImportSources>(),
    }),
    importCookies: defineRoute({
      path: "/desktop-browsers/import-cookies",
      method: "post",
      request: jsonRequest<
        EmptyInput,
        ExperimentalDesktopBrowserImportCookiesInput
      >(desktopBrowserImportCookiesRequestSchema),
      response: jsonResponse<ExperimentalDesktopBrowserImportOutcome>(),
    }),
  },

  hosts: {
    create: defineRoute({
      path: "/hosts",
      method: "post",
      request: jsonRequest<EmptyInput, CreateMachineRequest>(
        createMachineRequestSchema,
      ),
      response: jsonResponse<Host>({ status: 201 }),
    }),
    createJoinCode: defineRoute({
      path: "/hosts/join-codes",
      method: "post",
      request: jsonRequest<EmptyInput, CreateHostJoinCodeRequest>(
        createHostJoinCodeRequestSchema,
      ),
      response: jsonResponse<CreateHostJoinCodeResponse>({ status: 201 }),
    }),
    list: defineRoute({
      path: "/hosts",
      method: "get",
      request: optionalQueryRequest<EmptyInput, HostListQuery>(
        hostListQuerySchema,
      ),
      response: jsonResponse<Host[]>(),
    }),
    get: defineRoute({
      path: "/hosts/:id",
      method: "get",
      request: optionalQueryRequest<PathId, HostGetQuery>(hostGetQuerySchema),
      response: jsonResponse<
        Host & {
          connectMachineId: string | null;
          threadStorageRootPath: string | null;
        }
      >(),
    }),
    enrollmentCommand: defineRoute({
      path: "/hosts/:id/enrollment-command",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<HostEnrollmentCommandResponse>(),
    }),
    reconnect: defineRoute({
      path: "/hosts/:id/reconnect-commands",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<HostReconnectResponse>({ status: 201 }),
    }),
    update: defineRoute({
      path: "/hosts/:id",
      method: "patch",
      request: jsonRequest<PathId, UpdateHostRequest>(updateHostRequestSchema),
      response: jsonResponse<Host>(),
    }),
    updatePermissionCeiling: defineRoute({
      path: "/hosts/:id/permission-ceiling",
      method: "patch",
      request: jsonRequest<PathId, UpdateHostPermissionCeilingRequest>(
        updateHostPermissionCeilingRequestSchema,
      ),
      response: jsonResponse<Host>(),
    }),
    retryUpdate: defineRoute({
      path: "/hosts/:id/retry-update",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<HostRetryUpdateResponse>(),
    }),
    reconcile: defineRoute({
      path: "/hosts/:id/reconcile",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<Host, 202>({ status: 202 }),
    }),
    suspend: defineRoute({
      path: "/hosts/:id/suspend",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<Host, 202>({ status: 202 }),
    }),
    resume: defineRoute({
      path: "/hosts/:id/resume",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<Host, 202>({ status: 202 }),
    }),
    retryCleanup: defineRoute({
      path: "/hosts/:id/retry-cleanup",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<HostRemovalResponse>(),
    }),
    delete: defineRoute({
      path: "/hosts/:id",
      method: "delete",
      request: optionalQueryRequest<PathId, HostDeleteQuery>(
        hostDeleteQuerySchema,
      ),
      response: jsonResponse<HostRemovalResponse>(),
    }),
    directory: defineRoute({
      path: "/hosts/:id/directory",
      method: "get",
      request: queryRequest<PathId, HostDirectoryQuery>(
        hostDirectoryQuerySchema,
      ),
      response: jsonResponse<HostDirectoryListing>(),
    }),
    discoveredRepos: defineRoute({
      path: "/hosts/:id/discovered-repos",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<HostDiscoveredReposResponse>(),
    }),
    file: defineRoute({
      path: "/hosts/:id/files/:filePath{.+}",
      method: "get",
      request: noRequest<PathIdAndFilePath>(),
      response: binaryResponse<Uint8Array>(),
    }),
    cloneDefaultPath: defineRoute({
      path: "/hosts/:id/clone-default-path",
      method: "get",
      request: queryRequest<PathId, HostCloneDefaultPathQuery>(
        hostCloneDefaultPathQuerySchema,
      ),
      response: jsonResponse<HostCloneDefaultPathResponse>(),
    }),
    pathsExist: defineRoute({
      path: "/hosts/:id/paths/exist",
      method: "post",
      request: jsonRequest<PathId, HostPathsExistRequest>(
        hostPathsExistRequestSchema,
      ),
      response: jsonResponse<HostPathsExistResponse>(),
    }),
    pickFolder: defineRoute({
      path: "/hosts/:id/pick-folder",
      method: "post",
      request: jsonRequest<PathId, HostPickFolderRequest>(
        hostPickFolderRequestSchema,
      ),
      response: jsonResponse<HostPickFolderResponse>(),
    }),
    providerCliStatus: defineRoute({
      path: "/hosts/:id/provider-clis/status",
      method: "get",
      request: optionalQueryRequest<PathId, HostProviderCliStatusQuery>(
        hostProviderCliStatusQuerySchema,
      ),
      response: jsonResponse<HostProviderCliStatusResponse>(),
    }),
    providerCliInstall: defineRoute({
      path: "/hosts/:id/provider-clis/install",
      method: "post",
      request: jsonRequest<PathId, HostProviderCliInstallRequest>(
        hostProviderCliInstallRequestSchema,
      ),
      response: textResponse<HostProviderCliInstallEvent>(),
    }),
    providerCliInstallJobStart: defineRoute({
      path: "/hosts/:id/provider-clis/install-jobs",
      method: "post",
      request: jsonRequest<PathId, HostProviderCliInstallRequest>(
        hostProviderCliInstallRequestSchema,
      ),
      response: jsonResponse<HostProviderCliInstallJobResponse, 202>({
        status: 202,
      }),
    }),
    providerCliInstallJobList: defineRoute({
      path: "/hosts/:id/provider-clis/install-jobs",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<HostProviderCliInstallJobListResponse>(),
    }),
    providerCliInstallJobGet: defineRoute({
      path: "/hosts/:id/provider-clis/install-jobs/:jobId",
      method: "get",
      request: noRequest<PathIdAndJobId>(),
      response: jsonResponse<HostProviderCliInstallJobResponse>(),
    }),
    deleteOldServerCopy: defineRoute({
      path: "/hosts/:id/old-server-copy",
      method: "delete",
      request: noRequest<PathId>(),
      response: jsonResponse<DeleteOldServerCopyResponse>(),
    }),
    oldServerCopyDeleteJobStart: defineRoute({
      path: "/hosts/:id/old-server-copy/delete-jobs",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<OldServerCopyDeleteJobResponse, 202>({
        status: 202,
      }),
    }),
    oldServerCopyDeleteJobGet: defineRoute({
      path: "/hosts/:id/old-server-copy/delete-jobs/:jobId",
      method: "get",
      request: noRequest<PathIdAndJobId>(),
      response: jsonResponse<OldServerCopyDeleteJobResponse>(),
    }),
  },
  server: {
    checkMove: defineRoute({
      path: "/server/move/check",
      method: "post",
      request: jsonRequest<EmptyInput, ServerMoveCheckRequest>(
        serverMoveCheckRequestSchema,
      ),
      response: jsonResponse<ServerMoveCheckResponse>(),
    }),
    startMove: defineRoute({
      path: "/server/move",
      method: "post",
      request: jsonRequest<EmptyInput, ServerMoveStartRequest>(
        serverMoveStartRequestSchema,
      ),
      response: jsonResponse<ServerMoveStatus>(),
    }),
    moveStatus: defineRoute({
      path: "/server/move",
      method: "get",
      request: noRequest(),
      response: jsonResponse<ServerMoveStatusResponse>(),
    }),
    cancelMove: defineRoute({
      path: "/server/move/cancel",
      method: "post",
      request: noRequest(),
      response: jsonResponse<ServerMoveStatus>(),
    }),
    export: defineRoute({
      path: "/server/export",
      method: "post",
      request: noRequest(),
      response: binaryResponse<Uint8Array>(),
    }),
    sweepFailures: defineRoute({
      path: "/server/sweep-failures",
      method: "get",
      request: noRequest(),
      response: jsonResponse<ServerSweepFailuresResponse>(),
    }),
    retrySweepFailures: defineRoute({
      path: "/server/sweep-failures/retry",
      method: "post",
      request: noRequest(),
      response: jsonResponse<ServerSweepRetryResponse>(),
    }),
  },

  terminals: {
    list: defineRoute({
      path: "/terminals",
      method: "get",
      request: queryRequest<EmptyInput, TerminalListQuery>(
        terminalListQuerySchema,
      ),
      response: jsonResponse<TerminalListResponse>(),
    }),
    create: defineRoute({
      path: "/terminals",
      method: "post",
      request: jsonRequest<EmptyInput, CreateTerminalRequest>(
        createTerminalRequestSchema,
      ),
      response: jsonResponse<TerminalSession>({ status: 201 }),
    }),
    get: defineRoute({
      path: "/terminals/:terminalId",
      method: "get",
      request: noRequest<PathTerminal>(),
      response: jsonResponse<TerminalSession>(),
    }),
    update: defineRoute({
      path: "/terminals/:terminalId",
      method: "patch",
      request: jsonRequest<PathTerminal, UpdateTerminalRequest>(
        updateTerminalRequestSchema,
      ),
      response: jsonResponse<TerminalSession>(),
    }),
    restart: defineRoute({
      path: "/terminals/:terminalId/restart",
      method: "post",
      request: jsonRequest<PathTerminal, RestartTerminalRequest>(
        restartTerminalRequestSchema,
      ),
      response: jsonResponse<TerminalSession>({ status: 201 }),
    }),
    close: defineRoute({
      path: "/terminals/:terminalId/close",
      method: "post",
      request: jsonRequest<PathTerminal, CloseTerminalRequest>(
        closeTerminalRequestSchema,
      ),
      response: jsonResponse<TerminalSession>(),
    }),
    input: defineRoute({
      path: "/terminals/:terminalId/input",
      method: "post",
      request: jsonRequest<PathTerminal, TerminalInputRequest>(
        terminalInputRequestSchema,
      ),
      response: jsonResponse<TerminalSession>(),
    }),
    resize: defineRoute({
      path: "/terminals/:terminalId/resize",
      method: "post",
      request: jsonRequest<PathTerminal, TerminalResizeRequest>(
        terminalResizeRequestSchema,
      ),
      response: jsonResponse<TerminalSession>(),
    }),
    output: defineRoute({
      path: "/terminals/:terminalId/output",
      method: "get",
      request: optionalQueryRequest<PathTerminal, TerminalOutputQuery>(
        terminalOutputQuerySchema,
      ),
      response: jsonResponse<TerminalOutputResponse>(),
    }),
  },

  environments: {
    cleanup: defineRoute({
      path: "/environments/:id/cleanup",
      method: "post",
      request: optionalQueryRequest<PathId, EnvironmentCleanupQuery>(
        environmentCleanupQuerySchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    list: defineRoute({
      path: "/environments",
      method: "get",
      request: optionalQueryRequest<EmptyInput, ListEnvironmentsQuery>(
        listEnvironmentsQuerySchema,
      ),
      response: jsonResponse<Environment[]>(),
    }),
    create: defineRoute({
      path: "/environments",
      method: "post",
      request: jsonRequest<EmptyInput, CreateEnvironmentRequest>(
        createEnvironmentRequestSchema,
      ),
      response: [
        jsonResponse<Environment>({ status: 201 }),
        jsonResponse<ApiError>({ status: 404 }),
        jsonResponse<ApiError>({ status: 409 }),
      ],
    }),
    delete: defineRoute({
      path: "/environments/:id",
      method: "delete",
      request: noRequest<PathId>(),
      response: [
        jsonResponse<OperationResponse>(),
        jsonResponse<ApiError>({ status: 404 }),
        jsonResponse<ApiError>({ status: 409 }),
      ],
    }),
    get: defineRoute({
      path: "/environments/:id",
      method: "get",
      request: noRequest<PathId>(),
      response: [
        jsonResponse<Environment>(),
        jsonResponse<ApiError>({ status: 404 }),
      ],
    }),
    update: defineRoute({
      path: "/environments/:id",
      method: "patch",
      request: jsonRequest<PathId, UpdateEnvironmentRequest>(
        updateEnvironmentRequestSchema,
      ),
      response: jsonResponse<Environment>(),
    }),
    repos: defineRoute({
      path: "/environments/:id/repos",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<EnvironmentReposResponse>(),
    }),
    paths: defineRoute({
      path: "/environments/:id/paths",
      method: "get",
      request: queryRequest<PathId, EnvironmentPathsQuery>(
        environmentPathsQuerySchema,
      ),
      response: jsonResponse<WorkspaceSearchPathListResponse>(),
    }),
    file: defineRoute({
      path: "/environments/:id/files/:filePath{.+}",
      method: "get",
      request: noRequest<PathIdAndFilePath>(),
      response: binaryResponse<Uint8Array>(),
    }),
    revisionFile: defineRoute({
      path: "/environments/:id/revisions/:ref/files/:filePath{.+}",
      method: "get",
      request: noRequest<PathIdRefAndFilePath>(),
      response: binaryResponse<Uint8Array>(),
    }),
    actions: defineRoute({
      path: "/environments/:id/actions",
      method: "post",
      request: jsonRequest<PathId, EnvironmentActionRequest>(
        environmentActionRequestSchema,
      ),
      response: [
        jsonResponse<EnvironmentActionResponse>(),
        jsonResponse<EnvironmentActionApiError>({ status: 409 }),
        jsonResponse<ApiError>({ status: 404 }),
      ],
    }),
    archiveThreads: defineRoute({
      path: "/environments/:id/archive-threads",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<EnvironmentArchiveThreadsResponse>(),
    }),
  },

  threadSections: {
    list: defineRoute({
      path: "/thread-sections",
      method: "get",
      request: noRequest<EmptyInput>(),
      response: jsonResponse<ThreadSectionResponse[]>(),
    }),
    create: defineRoute({
      path: "/thread-sections",
      method: "post",
      request: jsonRequest<EmptyInput, CreateThreadSectionRequest>(
        createThreadSectionRequestSchema,
      ),
      response: [
        jsonResponse<ThreadSectionResponse>({ status: 201 }),
        jsonResponse<ApiError>({ status: 409 }),
      ],
    }),
    update: defineRoute({
      path: "/thread-sections",
      method: "patch",
      request: jsonRequest<EmptyInput, UpdateThreadSectionRequest>(
        updateThreadSectionRequestSchema,
      ),
      response: [
        jsonResponse<ThreadSectionMutationResponse>(),
        jsonResponse<ApiError>({ status: 404 }),
        jsonResponse<ApiError>({ status: 409 }),
      ],
    }),
    delete: defineRoute({
      path: "/thread-sections",
      method: "delete",
      request: jsonRequest<EmptyInput, DeleteThreadSectionRequest>(
        deleteThreadSectionRequestSchema,
      ),
      response: [
        jsonResponse<ThreadSectionMutationResponse>(),
        jsonResponse<ApiError>({ status: 404 }),
      ],
    }),
  },

  threads: {
    sidebarPage: defineRoute({
      path: "/threads/sidebar-page",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SidebarThreadPageQuery>(
        sidebarThreadPageQuerySchema,
      ),
      response: jsonResponse<SidebarThreadPageResponse>(),
    }),
    list: defineRoute({
      path: "/threads",
      method: "get",
      request: optionalQueryRequest<EmptyInput, ThreadListQuery>(
        threadListQuerySchema,
      ),
      response: jsonResponse<ThreadListResponse>(),
    }),
    /**
     * Grouped `SELECT count(*)` over threads. Exists because a plugin gate
     * that limits concurrency must count without loading: `threads.list`
     * would page rows into memory and still miscount past its limit.
     */
    count: defineRoute({
      path: "/threads/count",
      method: "get",
      request: optionalQueryRequest<EmptyInput, ThreadCountQuery>(
        threadCountQuerySchema,
      ),
      response: jsonResponse<ThreadCountResponse>(),
    }),
    /**
     * The threads occupying capacity right now, as rows rather than a count.
     * A limiter needs to know *which* threads are running to hold several
     * pools at once — `threads.count` answers one pool per request and cannot
     * reconcile a global limit with a per-host one from separate counts.
     */
    running: defineRoute({
      path: "/threads/running",
      method: "get",
      request: noRequest(),
      response: jsonResponse<ThreadRunningResponse>(),
    }),
    search: defineRoute({
      path: "/threads/search",
      method: "get",
      request: queryRequest<EmptyInput, ThreadSearchQuery>(
        threadSearchQuerySchema,
      ),
      response: jsonResponse<ThreadSearchResponse>(),
    }),
    resolveMentions: defineRoute({
      path: "/threads/resolve-mentions",
      method: "post",
      request: jsonRequest<EmptyInput, ResolveThreadMentionsRequest>(
        resolveThreadMentionsRequestSchema,
      ),
      response: jsonResponse<ResolveThreadMentionsResponse>(),
    }),
    create: defineRoute({
      path: "/threads",
      method: "post",
      request: jsonRequest<EmptyInput, CreateThreadRequest>(
        createThreadRequestSchema,
      ),
      response: jsonResponse<ThreadResponse>({ status: 201 }),
    }),
    fork: defineRoute({
      path: "/threads/fork",
      method: "post",
      request: jsonRequest<EmptyInput, ForkThreadRequest>(
        forkThreadRequestSchema,
      ),
      response: jsonResponse<ThreadResponse>({ status: 201 }),
    }),
    get: defineRoute({
      path: "/threads/:id",
      method: "get",
      request: optionalQueryRequest<PathId, ThreadGetQuery>(
        threadGetQuerySchema,
      ),
      response: jsonResponse<ThreadResponse | ThreadWithIncludesResponse>(),
    }),
    update: defineRoute({
      path: "/threads/:id",
      method: "patch",
      request: jsonRequest<PathId, UpdateThreadRequest>(
        updateThreadRequestSchema,
      ),
      response: jsonResponse<ThreadResponse>(),
    }),
    /**
     * Each of `threadIds` (1–200) that exists, with its ancestors' ids from
     * the parent up to the root; archived and deleted threads included.
     * Unknown ids are omitted.
     */
    ancestors: defineRoute({
      path: "/threads/ancestors",
      method: "post",
      request: jsonRequest<EmptyInput, ThreadAncestorsListRequest>(
        threadAncestorsListRequestSchema,
      ),
      response: jsonResponse<ThreadAncestorsListResponse>(),
    }),
    /**
     * Each of `threadIds` (1–200) that exists and is not deleted, with the
     * ids of every thread below it, children first. Archived and hidden
     * descendants are omitted unless `includeArchived` / `includeHidden` is
     * true, but threads below them are still returned; deleted threads and
     * unknown ids are always omitted.
     */
    descendants: defineRoute({
      path: "/threads/descendants",
      method: "post",
      request: jsonRequest<EmptyInput, ThreadDescendantsListRequest>(
        threadDescendantsListRequestSchema,
      ),
      response: jsonResponse<ThreadDescendantsListResponse>(),
    }),
    /**
     * Each of `threadIds` (1–200) that exists and is not deleted, with the
     * ids of the visible threads that archiving (`action: "archive"`) or
     * deleting (`action: "delete"`) it would also affect: the same cascade
     * the archive-all and delete routes apply. Archive omits threads that
     * are already archived; delete includes them. Hidden threads, deleted
     * threads and unknown ids are omitted.
     */
    cascade: defineRoute({
      path: "/threads/cascade",
      method: "post",
      request: jsonRequest<EmptyInput, ThreadCascadeListRequest>(
        threadCascadeListRequestSchema,
      ),
      response: jsonResponse<ThreadCascadeListResponse>(),
    }),
    pluginMetadata: {
      /**
       * `pluginId`'s metadata for each of `threadIds` (1–200) that has any,
       * archived and deleted threads included. Threads without a namespace
       * and corrupt records are omitted.
       */
      list: defineRoute({
        path: "/threads/plugin-metadata",
        method: "post",
        request: jsonRequest<EmptyInput, PluginThreadMetadataListRequest>(
          pluginThreadMetadataListRequestSchema,
        ),
        response: jsonResponse<PluginThreadMetadataListResponse>(),
      }),
      get: defineRoute({
        path: "/threads/:id/plugin-metadata",
        method: "get",
        request: queryRequest<PathId, ThreadPluginMetadataQuery>(
          threadPluginMetadataQuerySchema,
        ),
        response: jsonResponse<ThreadPluginMetadataResponse>(),
      }),
      update: defineRoute({
        path: "/threads/:id/plugin-metadata",
        method: "patch",
        request: jsonRequest<PathId, UpdateThreadPluginMetadataRequest>(
          updateThreadPluginMetadataRequestSchema,
        ),
        response: jsonResponse<ThreadPluginMetadataResponse>(),
      }),
    },
    delete: defineRoute({
      path: "/threads/:id",
      method: "delete",
      request: jsonRequest<PathId, DeleteThreadRequest>(
        deleteThreadRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    childSummary: defineRoute({
      path: "/threads/:id/child-summary",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadChildSummaryResponse>(),
    }),
    send: defineRoute({
      path: "/threads/:id/send",
      method: "post",
      request: jsonRequest<PathId, SendMessageRequest>(
        sendMessageRequestSchema,
      ),
      response: jsonResponse<SendMessageResponse>(),
    }),
    editMessage: defineRoute({
      path: "/threads/:id/edit-message",
      method: "post",
      request: jsonRequest<PathId, EditMessageRequest>(
        editMessageRequestSchema,
      ),
      response: jsonResponse<EditMessageResponse>(),
    }),
    /**
     * Retry a failed turn: re-submit it by reference, as an ordinary dispatch
     * attempt. `turnRequestId` null means the thread's most recent turn, whose
     * failure is what put the thread in `error`.
     */
    retry: defineRoute({
      path: "/threads/:id/retry",
      method: "post",
      request: jsonRequest<PathId, RetryTurnRequest>(retryTurnRequestSchema),
      response: jsonResponse<RetryTurnResponse>(),
    }),
    queuedMessages: defineRoute({
      path: "/threads/:id/queued-messages",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadQueuedMessageListResponse>(),
    }),
    /**
     * Create a queued message; senderThreadId preserves agent-to-agent context
     * until send time.
     */
    createQueuedMessage: defineRoute({
      path: "/threads/:id/queued-messages",
      method: "post",
      request: jsonRequest<PathId, CreateQueuedMessageRequest>(
        createQueuedMessageRequestSchema,
      ),
      response: jsonResponse<ThreadQueuedMessage>({ status: 201 }),
    }),
    updateQueuedMessage: defineRoute({
      path: "/threads/:id/queued-messages/:queuedMessageId",
      method: "patch",
      request: jsonRequest<
        PathThreadAndQueuedMessage,
        UpdateQueuedMessageRequest
      >(updateQueuedMessageRequestSchema),
      response: jsonResponse<ThreadQueuedMessage>(),
    }),
    sendQueuedMessage: defineRoute({
      path: "/threads/:id/queued-messages/:queuedMessageId/send",
      method: "post",
      request: jsonRequest<
        PathThreadAndQueuedMessage,
        SendQueuedMessageRequest
      >(sendQueuedMessageRequestSchema),
      response: jsonResponse<SendQueuedMessageResponse>(),
    }),
    /**
     * Hold a queued message while someone edits it: no automatic dispatch
     * claims it, and the drainable rows behind it wait, until the hold is
     * released, a save clears it, or `leaseMs` passes without a renewal.
     * Calling it again renews the lease. Responds 409 once a dispatch has
     * claimed the row.
     */
    holdQueuedMessageForEdit: defineRoute({
      path: "/threads/:id/queued-messages/:queuedMessageId/edit-hold",
      method: "post",
      request: noRequest<PathThreadAndQueuedMessage>(),
      response: jsonResponse<QueuedMessageEditHoldResponse>(),
    }),
    /**
     * Release an edit hold without saving, letting the row dispatch as it
     * would have. Releasing a row that is not held is a no-op.
     */
    releaseQueuedMessageEditHold: defineRoute({
      path: "/threads/:id/queued-messages/:queuedMessageId/edit-hold",
      method: "delete",
      request: noRequest<PathThreadAndQueuedMessage>(),
      response: jsonResponse<OperationResponse>(),
    }),
    reorderQueuedMessage: defineRoute({
      path: "/threads/:id/queued-messages/:queuedMessageId/order",
      method: "patch",
      request: jsonRequest<
        PathThreadAndQueuedMessage,
        ReorderQueuedMessageRequest
      >(reorderQueuedMessageRequestSchema),
      response: jsonResponse<ThreadQueuedMessageListResponse>(),
    }),
    setQueuedMessageGroupBoundary: defineRoute({
      path: "/threads/:id/queued-messages/group-boundary",
      method: "patch",
      request: jsonRequest<PathId, SetQueuedMessageGroupBoundaryRequest>(
        setQueuedMessageGroupBoundaryRequestSchema,
      ),
      response: jsonResponse<ThreadQueuedMessageListResponse>(),
    }),
    promptHistory: defineRoute({
      path: "/threads/:id/prompt-history",
      method: "get",
      request: optionalQueryRequest<PathId, PromptHistoryQuery>(
        promptHistoryQuerySchema,
      ),
      response: jsonResponse<PromptHistoryResponse>(),
    }),
    deleteQueuedMessage: defineRoute({
      path: "/threads/:id/queued-messages/:queuedMessageId",
      method: "delete",
      request: noRequest<PathThreadAndQueuedMessage>(),
      response: jsonResponse<OperationResponse>(),
    }),
    stop: defineRoute({
      path: "/threads/:id/stop",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<OperationResponse & { status: ThreadStatus }>(),
    }),
    compact: defineRoute({
      path: "/threads/:id/compact",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    clearContext: defineRoute({
      path: "/threads/:id/context/clear",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    cancelPlan: defineRoute({
      path: "/threads/:id/plan/cancel",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    clearGoal: defineRoute({
      path: "/threads/:id/goal/clear",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    backgroundTasks: defineRoute({
      path: "/threads/:id/background-tasks",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadBackgroundTasksResponse>(),
    }),
    stopBackgroundTask: defineRoute({
      path: "/threads/:id/background-tasks/:itemId/stop",
      method: "post",
      request: noRequest<PathThreadBackgroundTaskId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    open: defineRoute({
      path: "/threads/:id/open",
      method: "post",
      request: jsonRequest<PathId, ThreadOpenRequest>(threadOpenRequestSchema),
      response: jsonResponse<ThreadOpenResponse>(),
    }),
    paneAction: defineRoute({
      path: "/threads/:id/pane-action",
      method: "post",
      request: jsonRequest<PathId, ThreadPaneActionRequest>(
        threadPaneActionRequestSchema,
      ),
      response: jsonResponse<ThreadPaneActionResponse>(),
    }),
    environments: defineRoute({
      path: "/threads/:id/environments",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadEnvironmentLinksResponse>(),
    }),
    attachEnvironment: defineRoute({
      path: "/threads/:id/environments",
      method: "post",
      request: jsonRequest<PathId, AttachThreadEnvironmentRequest>(
        attachThreadEnvironmentRequestSchema,
      ),
      response: jsonResponse<ThreadEnvironmentLinksResponse>(),
    }),
    detachEnvironment: defineRoute({
      path: "/threads/:id/environments/:environmentId",
      method: "delete",
      request: noRequest<PathThreadEnvironmentId>(),
      response: jsonResponse<ThreadEnvironmentLinksResponse>(),
    }),
    tabs: defineRoute({
      path: "/threads/:id/tabs",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadTabsWireResponse>(),
    }),
    updateTabs: defineRoute({
      path: "/threads/:id/tabs",
      method: "put",
      request: jsonRequest<PathId, UpdateThreadTabsRequest>(
        updateThreadTabsRequestSchema,
      ),
      response: [
        jsonResponse<ThreadTabsWireResponse>(),
        jsonResponse<ApiError>({ status: 409 }),
      ],
    }),
    pin: defineRoute({
      path: "/threads/:id/pin",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadResponse>(),
    }),
    unpin: defineRoute({
      path: "/threads/:id/unpin",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadResponse>(),
    }),
    /**
     * Generate a new title from the thread's first task message, its latest
     * user messages, and the agent's latest replies, replacing the current
     * title unless it still fits. The title is unchanged when no title service
     * is available or generation fails, and the error says why.
     */
    regenerateTitle: defineRoute({
      path: "/threads/:id/title/regenerate",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadResponse>(),
    }),
    pinOrder: defineRoute({
      path: "/threads/:id/pin-order",
      method: "patch",
      request: jsonRequest<PathId, ReorderPinnedThreadRequest>(
        reorderPinnedThreadRequestSchema,
      ),
      response: jsonResponse<ThreadListResponse>(),
    }),
    interactions: defineRoute({
      path: "/threads/:id/interactions",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadPendingInteractionsResponse>(),
    }),
    interaction: defineRoute({
      path: "/threads/:id/interactions/:interactionId",
      method: "get",
      request: noRequest<PathThreadInteractionId>(),
      response: jsonResponse<PendingInteraction>(),
    }),
    resolveInteraction: defineRoute({
      path: "/threads/:id/interactions/:interactionId/resolve",
      method: "post",
      request: jsonRequest<
        PathThreadInteractionId,
        ResolvePendingInteractionRequest
      >(resolvePendingInteractionRequestSchema),
      response: jsonResponse<PendingInteraction>(),
    }),
    respondToInteraction: defineRoute({
      path: "/threads/:id/interactions/:interactionId/respond",
      method: "post",
      request: jsonRequest<
        PathThreadInteractionId,
        RespondPluginInteractionRequest
      >(respondPluginInteractionRequestSchema),
      response: jsonResponse<PendingInteraction>(),
    }),
    cancelInteraction: defineRoute({
      path: "/threads/:id/interactions/:interactionId/cancel",
      method: "post",
      request: noRequest<PathThreadInteractionId>(),
      response: jsonResponse<PendingInteraction>(),
    }),
    archiveAll: defineRoute({
      path: "/threads/:id/archive-all",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadArchiveAllResponse>(),
    }),
    unarchive: defineRoute({
      path: "/threads/:id/unarchive",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<OperationResponse>(),
    }),
    /**
     * Download the thread as a self-contained thread file: zstd-compressed JSONL
     * with a header line naming the thread, then the thread's rows, every event
     * in sequence order, and its attachments. A deleted thread can still be
     * exported until its purge starts; 409 after that.
     */
    exportThread: defineRoute({
      path: "/threads/:id/export",
      method: "get",
      request: noRequest<PathId>(),
      response: binaryResponse<Uint8Array>(),
    }),
    /**
     * Import a thread file, recreating a deleted thread in its project. A
     * recreated archived thread counts as archived now. 404 when the project
     * is not on this server; 400 when the file is not a thread file or uses an
     * unknown format version; 409 when the thread still exists, is still being
     * deleted, or another import or export of it is running.
     */
    importThread: defineRoute({
      path: "/threads/import",
      method: "post",
      request: formRequest<EmptyInput, ThreadImportForm>(),
      response: jsonResponse<ThreadImportResponse>(),
    }),
    /**
     * Ask the environment provider to restore a thread's destroyed environment
     * and attach the result; the provider decides what restoring means, such
     * as checking the recorded branch out again. Sends to such a thread fail
     * until this runs. Answers
     * the thread as it now stands — `starting`, with provisioning underway —
     * and starts no turn: the thread settles back to `idle` once the workspace
     * is ready. Refused unless `canRestoreEnvironment` is true.
     */
    restoreEnvironment: defineRoute({
      path: "/threads/:id/restore-environment",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadResponse>(),
    }),
    read: defineRoute({
      path: "/threads/:id/read",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadResponse>(),
    }),
    unread: defineRoute({
      path: "/threads/:id/unread",
      method: "post",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadResponse>(),
    }),
    timeline: defineRoute({
      path: "/threads/:id/timeline",
      method: "get",
      request: optionalQueryRequest<PathId, ThreadTimelineQuery>(
        threadTimelineQuerySchema,
      ),
      response: jsonResponse<ThreadTimelineReadResponse>(),
    }),
    context: defineRoute({
      path: "/threads/:id/context",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadContextResponse>(),
    }),
    headState: defineRoute({
      path: "/threads/:id/head-state",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadHeadStateResponse>(),
    }),
    conversationOutline: defineRoute({
      path: "/threads/:id/conversation-outline",
      method: "get",
      request: queryRequest<PathId, ThreadConversationOutlineQuery>(
        threadConversationOutlineQuerySchema,
      ),
      response: jsonResponse<ThreadConversationOutlineResponse>(),
    }),
    timelineTurnSummaryDetails: defineRoute({
      path: "/threads/:id/timeline/turn-summary-details",
      method: "get",
      request: queryRequest<PathId, TimelineTurnSummaryDetailsQuery>(
        timelineTurnSummaryDetailsQuerySchema,
      ),
      response: jsonResponse<TimelineTurnSummaryDetailsResponse>(),
    }),
    output: defineRoute({
      path: "/threads/:id/output",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<{ output: string | null }>(),
    }),
    events: defineRoute({
      path: "/threads/:id/events",
      method: "get",
      request: optionalQueryRequest<PathId, ThreadEventsQuery>(
        threadEventsQuerySchema,
      ),
      response: jsonResponse<ThreadEventRow[]>(),
    }),
    message: defineRoute({
      path: "/threads/:id/messages/:seq",
      method: "get",
      request: optionalQueryRequest<PathThreadMessage, ThreadMessageQuery>(
        threadMessageQuerySchema,
      ),
      response: jsonResponse<ThreadMessageResponse>(),
    }),
    eventWait: defineRoute({
      path: "/threads/:id/events/wait",
      method: "get",
      request: queryRequest<PathId, ThreadEventWaitQuery>(
        threadEventWaitQuerySchema,
      ),
      response: jsonResponse<ThreadEventRow | null>(),
    }),
    /**
     * Long-polls for a change that can end a status wait: answers with the
     * thread as soon as its status is not `notStatus` or its queued messages
     * change, and with 204 when `waitMs` (at most 60000) passes first.
     */
    statusWait: defineRoute({
      path: "/threads/:id/status/wait",
      method: "get",
      request: queryRequest<PathId, ThreadStatusWaitQuery>(
        threadStatusWaitQuerySchema,
      ),
      response: jsonResponse<ThreadResponse | null>(),
    }),
    defaultExecutionOptions: defineRoute({
      path: "/threads/:id/default-execution-options",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ResolvedThreadExecutionOptions | null>(),
    }),
    storageFiles: defineRoute({
      path: "/threads/:id/thread-storage/files",
      method: "get",
      request: optionalQueryRequest<PathId, ThreadStorageFilesQuery>(
        threadStorageFilesQuerySchema,
      ),
      response: jsonResponse<ThreadStorageFileListResponse>(),
    }),
    storageLocation: defineRoute({
      path: "/threads/:id/thread-storage/location",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<ThreadStorageLocationResponse>(),
    }),
    storageFile: defineRoute({
      path: "/threads/:id/thread-storage/files/:filePath{.+}",
      method: "get",
      request: noRequest<PathIdAndFilePath>(),
      response: binaryResponse<Uint8Array>(),
    }),
    hostFile: defineRoute({
      path: "/threads/:id/host-files/:filePath{.+}",
      method: "get",
      request: noRequest<PathIdAndFilePath>(),
      response: binaryResponse<Uint8Array>(),
    }),
    storagePaths: defineRoute({
      path: "/threads/:id/thread-storage/paths",
      method: "get",
      request: queryRequest<PathId, ThreadStoragePathsQuery>(
        threadStoragePathsQuerySchema,
      ),
      response: jsonResponse<ThreadStoragePathListResponse>(),
    }),
  },

  queue: {
    /**
     * Every live queued row, optionally narrowed to one thread or one
     * wait holder. Cross-thread because "what is queued right now" is a
     * whole-workspace question (`bb thread queue list` with no thread, a
     * limiter plugin's own bookkeeping, a router recovering its rows after a
     * restart) that no single thread's list can answer.
     */
    list: defineRoute({
      path: "/queued-messages",
      method: "get",
      request: optionalQueryRequest<EmptyInput, QueuedMessageListQuery>(
        queuedMessageListQuerySchema,
      ),
      response: jsonResponse<ThreadQueuedMessageListResponse>(),
    }),
  },

  system: {
    setMachineEnvironmentVariable: defineRoute({
      path: "/settings/machine-environment",
      method: "post",
      request: jsonRequest<EmptyInput, MachineEnvironmentSet>(
        machineEnvironmentSetSchema,
      ),
      response: jsonResponse<MachineEnvironmentList>(),
    }),
    deleteMachineEnvironmentVariable: defineRoute({
      path: "/settings/machine-environment",
      method: "delete",
      request: jsonRequest<EmptyInput, MachineEnvironmentDelete>(
        machineEnvironmentDeleteSchema,
      ),
      response: jsonResponse<MachineEnvironmentList>(),
    }),

    machineEnvironment: defineRoute({
      path: "/settings/machine-environment",
      method: "get",
      request: noRequest(),
      response: jsonResponse<MachineEnvironmentList>(),
    }),
    replaceMachineEnvironment: defineRoute({
      path: "/settings/machine-environment",
      method: "put",
      request: jsonRequest<EmptyInput, MachineEnvironmentReplace>(
        machineEnvironmentReplaceSchema,
      ),
      response: jsonResponse<MachineEnvironmentList>(),
    }),
    attention: defineRoute({
      path: "/system/attention",
      method: "get",
      request: noRequest(),
      response: jsonResponse<SystemAttentionResponse>(),
    }),
    mobileAppReleases: defineRoute({
      path: "/system/mobile-app-releases",
      method: "get",
      request: noRequest(),
      response: jsonResponse<SystemMobileAppReleasesResponse>(),
    }),
    quitStatus: defineRoute({
      path: "/system/quit-status",
      method: "get",
      request: noRequest(),
      response: jsonResponse<DesktopQuitStatus>(),
    }),
    config: defineRoute({
      path: "/system/config",
      method: "get",
      request: noRequest(),
      response: jsonResponse<SystemConfigResponse>(),
    }),
    aiServices: defineRoute({
      path: "/system/ai-services",
      method: "get",
      request: noRequest(),
      response: jsonResponse<SystemAiServicesResponse>(),
    }),
    setAiServiceSelection: defineRoute({
      path: "/system/ai-services/selection",
      method: "put",
      request: jsonRequest<EmptyInput, SetAiServiceSelectionRequest>(
        setAiServiceSelectionRequestSchema,
      ),
      response: jsonResponse<SystemAiServicesResponse>(),
    }),
    testAiService: defineRoute({
      path: "/system/ai-services/test",
      method: "post",
      request: jsonRequest<EmptyInput, TestAiServiceRequest>(
        testAiServiceRequestSchema,
      ),
      response: jsonResponse<TestAiServiceResponse>(),
    }),
    setupGuide: defineRoute({
      path: "/system/setup-guide",
      method: "get",
      request: noRequest(),
      response: jsonResponse<SystemSetupGuideResponse>(),
    }),
    recordTelemetryEvent: defineRoute({
      path: "/system/telemetry/events",
      method: "post",
      request: jsonRequest<EmptyInput, RecordTelemetryEventRequest>(
        recordTelemetryEventRequestSchema,
      ),
      response: jsonResponse<OperationResponse>(),
    }),
    generalSettings: defineRoute({
      path: "/settings/general",
      method: "put",
      request: jsonRequest<EmptyInput, AppSettingsUpdate>(
        appSettingsUpdateSchema,
      ),
      response: jsonResponse<
        AppSettings & { showUnhandledProviderEvents?: boolean }
      >(),
    }),
    keyboardSettings: defineRoute({
      path: "/settings/keyboard",
      method: "put",
      request: jsonRequest<EmptyInput, AppKeybindingOverrides>(
        appKeybindingOverridesSchema,
      ),
      response: jsonResponse<AppKeybindingOverrides>(),
    }),
    experiments: defineRoute({
      path: "/settings/experiments",
      method: "put",
      request: jsonRequest<EmptyInput, ExperimentUpdates>(
        experimentUpdatesSchema,
      ),
      response: jsonResponse<ReportedExperiments>(),
    }),
    appearance: defineRoute({
      path: "/settings/appearance",
      method: "put",
      request: jsonRequest<EmptyInput, AppThemeSelection>(
        appThemeSelectionSchema,
      ),
      response: jsonResponse<AppTheme>(),
    }),
    uiPreferences: defineRoute({
      path: "/preferences/ui",
      method: "get",
      request: noRequest(),
      response: jsonResponse<UiPreferencesResponse>(),
    }),
    updateUiPreference: defineRoute({
      path: "/preferences/ui/:key",
      method: "put",
      request: jsonRequest<PathUiPreferenceKey, UpdateUiPreferenceRequest>(
        updateUiPreferenceRequestSchema,
      ),
      response: [
        jsonResponse<UiPreferenceResponse>(),
        jsonResponse<ApiError>({ status: 404 }),
        jsonResponse<ApiError>({ status: 409 }),
      ],
    }),
    resetUiPreference: defineRoute({
      path: "/preferences/ui/:key",
      method: "delete",
      request: noRequest<PathUiPreferenceKey>(),
      response: [
        jsonResponse<UiPreferenceResponse>(),
        jsonResponse<ApiError>({ status: 404 }),
      ],
    }),
    themes: defineRoute({
      path: "/settings/themes",
      method: "get",
      request: noRequest(),
      response: jsonResponse<ThemeCatalogResponse>(),
    }),
    /**
     * Resolve a built-in, custom, or plugin theme exactly as activating it
     * would, without persisting anything. The Settings palette hover preview
     * and `bb theme show <id>` read it; `faviconColor` echoes the stored
     * appearance because the response is a full `AppTheme`.
     */
    resolveTheme: defineRoute({
      path: "/settings/themes/:id",
      method: "get",
      request: noRequest<PathId>(),
      response: jsonResponse<AppTheme>(),
    }),
    reloadConfig: defineRoute({
      path: "/system/config/reload",
      method: "post",
      request: noRequest(),
      response: jsonResponse<SystemConfigReloadResponse>(),
    }),
    cliSkillsStatus: defineRoute({
      path: "/system/cli-skills",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SystemCliSkillsStatusQuery>(
        systemCliSkillsStatusQuerySchema,
      ),
      response: jsonResponse<SystemCliSkillsStatusResponse>(),
    }),
    installCliSkills: defineRoute({
      path: "/system/cli-skills/install",
      method: "post",
      request: jsonRequest<EmptyInput, SystemInstallCliSkillsRequest>(
        systemInstallCliSkillsRequestSchema,
      ),
      response: jsonResponse<SystemInstallCliSkillsResponse>(),
    }),
    executionOptions: defineRoute({
      path: "/system/execution-options",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SystemExecutionOptionsQuery>(
        systemExecutionOptionsQuerySchema,
      ),
      response: jsonResponse<SystemExecutionOptionsResponse>(),
    }),
    environmentProviders: defineRoute({
      path: "/system/environment-providers",
      method: "get",
      request: optionalQueryRequest<
        EmptyInput,
        SystemEnvironmentProvidersQuery
      >(systemEnvironmentProvidersQuerySchema),
      response: jsonResponse<SystemEnvironmentProvidersResponse>(),
    }),
    machineProviders: defineRoute({
      path: "/system/machine-providers",
      method: "get",
      request: noRequest(),
      response: jsonResponse<SystemMachineProvidersResponse>(),
    }),
    providers: defineRoute({
      path: "/system/providers",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SystemProvidersQuery>(
        systemProvidersQuerySchema,
      ),
      response: jsonResponse<SystemProviderInfo[]>(),
    }),
    providerCatalog: defineRoute({
      path: "/system/providers/catalog",
      method: "get",
      request: noRequest(),
      response: jsonResponse<SystemProviderCatalogEntry[]>(),
    }),
    providerEnabled: defineRoute({
      path: "/system/providers/:id/enabled",
      method: "put",
      request: jsonRequest<PathId, SystemProviderEnabledRequest>(
        systemProviderEnabledRequestSchema,
      ),
      response: jsonResponse<SystemProviderCatalogEntry[]>(),
    }),
    providerLogo: defineRoute({
      path: "/system/providers/:id/logo",
      method: "get",
      request: noRequest<PathId>(),
      response: binaryResponse<Uint8Array>(),
    }),
    providerStates: defineRoute({
      path: "/system/providers/state",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SystemProviderStatesQuery>(
        systemProviderStatesQuerySchema,
      ),
      response: jsonResponse<SystemProviderStatesResponse>(),
    }),
    usageLimits: defineRoute({
      path: "/system/usage-limits",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SystemUsageLimitsQuery>(
        systemUsageLimitsQuerySchema,
      ),
      response: jsonResponse<ProviderUsageResponse>(),
    }),
    voiceTranscription: defineRoute({
      path: "/system/voice-transcription",
      method: "post",
      request: formRequest<EmptyInput, SystemVoiceTranscriptionForm>(),
      response: jsonResponse<SystemVoiceTranscriptionResponse>(),
    }),
    version: defineRoute({
      path: "/system/version",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SystemVersionQuery>(
        systemVersionQuerySchema,
      ),
      response: jsonResponse<SystemVersionResponse>(),
    }),
    appUpdate: defineRoute({
      path: "/system/app-update",
      method: "get",
      request: optionalQueryRequest<EmptyInput, SystemAppUpdateQuery>(
        systemAppUpdateQuerySchema,
      ),
      response: jsonResponse<SystemAppUpdateStatus>(),
    }),
    applyAppUpdate: defineRoute({
      path: "/system/app-update/apply",
      method: "post",
      request: jsonRequest<EmptyInput, SystemAppUpdateApplyRequest>(
        systemAppUpdateApplyRequestSchema,
      ),
      response: jsonResponse<SystemAppUpdateStatus>(),
    }),
    acknowledgeAppUpdate: defineRoute({
      path: "/system/app-update/acknowledge",
      method: "post",
      request: jsonRequest<EmptyInput, SystemAppUpdateAcknowledgeRequest>(
        systemAppUpdateAcknowledgeRequestSchema,
      ),
      response: jsonResponse<SystemAppUpdateStatus>(),
    }),
    scheduleAppUpdate: defineRoute({
      path: "/system/app-update/schedule",
      method: "post",
      request: noRequest<EmptyInput>(),
      response: jsonResponse<SystemAppUpdateStatus>(),
    }),
    cancelScheduledAppUpdate: defineRoute({
      path: "/system/app-update/schedule/cancel",
      method: "post",
      request: noRequest<EmptyInput>(),
      response: jsonResponse<SystemAppUpdateStatus>(),
    }),
    setAppUpdateAuto: defineRoute({
      path: "/system/app-update/auto",
      method: "post",
      request: jsonRequest<EmptyInput, SystemAppUpdateAutoRequest>(
        systemAppUpdateAutoRequestSchema,
      ),
      response: jsonResponse<SystemAppUpdateStatus>(),
    }),
    cliCommand: defineRoute({
      path: "/system/cli-command",
      method: "get",
      request: noRequest<EmptyInput>(),
      response: jsonResponse<SystemCliCommandStatus>(),
    }),
    installCliCommand: defineRoute({
      path: "/system/cli-command/install",
      method: "post",
      request: noRequest<EmptyInput>(),
      response: jsonResponse<SystemCliCommandStatus>(),
    }),
    removeCliCommand: defineRoute({
      path: "/system/cli-command/remove",
      method: "post",
      request: noRequest<EmptyInput>(),
      response: jsonResponse<SystemCliCommandStatus>(),
    }),
  },
};

export type PublicApiSchema = ApiSchemaFromRouteDescriptors<
  typeof publicApiRoutes
>;

export type PublicApiRoutes = Hono<{}, PublicApiSchema, "/">;
