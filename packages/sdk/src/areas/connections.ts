import {
  approveDeviceSignInResponseSchema,
  decideIncomingConsentResponseSchema,
  incomingConnectionRequestSchema,
  incomingWorkspaceConnectionListResponseSchema,
  locateThreadResponseSchema,
  removeWorkspaceConnectionResponseSchema,
  revokeIncomingConnectionResponseSchema,
  startWorkspaceSignInResponseSchema,
  workspaceConnectionListResponseSchema,
  workspaceConnectionSchema,
  workspaceSignInStateSchema,
  type ApproveDeviceSignInResponse,
  type DecideIncomingConsentResponse,
  type IncomingConnectionRequest,
  type IncomingWorkspaceConnectionListResponse,
  type LocateThreadResponse,
  type RemoveWorkspaceConnectionResponse,
  type RevokeIncomingConnectionResponse,
  type StartWorkspaceSignInRequest,
  type StartWorkspaceSignInResponse,
  type WorkspaceConnection,
  type WorkspaceConnectionListResponse,
  type WorkspaceSignInState,
} from "@bb/server-contract";
import type { CreateSdkAreaArgs } from "./common.js";

export type {
  ApproveDeviceSignInResponse,
  DecideIncomingConsentResponse,
  IncomingConnectionRequest,
  IncomingWorkspaceConnection,
  IncomingWorkspaceConnectionListResponse,
  LocateThreadResponse,
  RemoveWorkspaceConnectionResponse,
  RevokeIncomingConnectionResponse,
  StartWorkspaceSignInRequest,
  StartWorkspaceSignInResponse,
  WorkspaceConnection,
  WorkspaceConnectionListResponse,
  WorkspaceSignInState,
} from "@bb/server-contract";

export interface ExperimentalConnectionsArea {
  list(): Promise<WorkspaceConnectionListResponse>;
  get(args: { id: string }): Promise<WorkspaceConnection>;
  startSignIn(
    args: StartWorkspaceSignInRequest,
  ): Promise<StartWorkspaceSignInResponse>;
  signInState(args: { flowId: string }): Promise<WorkspaceSignInState>;
  remove(args: { id: string }): Promise<RemoveWorkspaceConnectionResponse>;
  reconnect(args: { id: string }): Promise<WorkspaceConnection>;
  resume(): Promise<WorkspaceConnectionListResponse>;
  locateThread(args: { threadId: string }): Promise<LocateThreadResponse>;
  listIncoming(): Promise<IncomingWorkspaceConnectionListResponse>;
  revokeIncoming(args: {
    id: string;
  }): Promise<RevokeIncomingConnectionResponse>;
  consentRequest(args: {
    oauthQuery: string;
  }): Promise<IncomingConnectionRequest>;
  decideConsent(args: {
    oauthQuery: string;
    approve: boolean;
  }): Promise<DecideIncomingConsentResponse>;
  deviceSignIn(args: { userCode: string }): Promise<IncomingConnectionRequest>;
  approveDeviceSignIn(args: {
    userCode: string;
    approve: boolean;
  }): Promise<ApproveDeviceSignInResponse>;
}

export function createConnectionsArea(
  args: CreateSdkAreaArgs,
): ExperimentalConnectionsArea {
  const { transport } = args;
  const connections = () => transport.api.v1.connections;
  return {
    async list() {
      return workspaceConnectionListResponseSchema.parse(
        await transport.readJson(connections().$get()),
      );
    },
    async get(input) {
      return workspaceConnectionSchema.parse(
        await transport.readJson(
          connections()[":id"].$get({ param: { id: input.id } }),
        ),
      );
    },
    async startSignIn(input) {
      return startWorkspaceSignInResponseSchema.parse(
        await transport.readJson(
          connections()["sign-ins"].$post({ json: input }),
        ),
      );
    },
    async signInState(input) {
      return workspaceSignInStateSchema.parse(
        await transport.readJson(
          connections()["sign-ins"][":flowId"].$get({
            param: { flowId: input.flowId },
          }),
        ),
      );
    },
    async remove(input) {
      return removeWorkspaceConnectionResponseSchema.parse(
        await transport.readJson(
          connections()[":id"].$delete({ param: { id: input.id } }),
        ),
      );
    },
    async reconnect(input) {
      return workspaceConnectionSchema.parse(
        await transport.readJson(
          connections()[":id"].reconnect.$post({ param: { id: input.id } }),
        ),
      );
    },
    async resume() {
      return workspaceConnectionListResponseSchema.parse(
        await transport.readJson(connections().resume.$post()),
      );
    },
    async locateThread(input) {
      return locateThreadResponseSchema.parse(
        await transport.readJson(
          connections()["locate-thread"].$get({
            query: { threadId: input.threadId },
          }),
        ),
      );
    },
    async listIncoming() {
      return incomingWorkspaceConnectionListResponseSchema.parse(
        await transport.readJson(connections().incoming.$get()),
      );
    },
    async revokeIncoming(input) {
      return revokeIncomingConnectionResponseSchema.parse(
        await transport.readJson(
          connections().incoming[":id"].$delete({ param: { id: input.id } }),
        ),
      );
    },
    async consentRequest(input) {
      return incomingConnectionRequestSchema.parse(
        await transport.readJson(
          connections().incoming.consents.$get({
            query: { oauthQuery: input.oauthQuery },
          }),
        ),
      );
    },
    async decideConsent(input) {
      return decideIncomingConsentResponseSchema.parse(
        await transport.readJson(
          connections().incoming.consents.$post({ json: input }),
        ),
      );
    },
    async deviceSignIn(input) {
      return incomingConnectionRequestSchema.parse(
        await transport.readJson(
          connections().incoming["device-approvals"].$get({
            query: { userCode: input.userCode },
          }),
        ),
      );
    },
    async approveDeviceSignIn(input) {
      return approveDeviceSignInResponseSchema.parse(
        await transport.readJson(
          connections().incoming["device-approvals"].$post({ json: input }),
        ),
      );
    },
  };
}
