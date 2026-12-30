import {
  accessLogResponseSchema,
  createInviteResponseSchema,
  currentPersonResponseSchema,
  inviteListResponseSchema,
  invitePreviewSchema,
  joinResponseSchema,
  operationResponseSchema,
  peopleResponseSchema,
  personSchema,
  placeAccessResponseSchema,
  openQuestionsResponseSchema,
  presenceResponseSchema,
  sharedThingsResponseSchema,
  type AccessLogResponse,
  type CreateInviteRequest,
  type CreateInviteResponse,
  type CurrentPersonResponse,
  type InviteListResponse,
  type InvitePreview,
  type JoinResponse,
  type OperationResponse,
  type PeopleResponse,
  type Person,
  type PlaceAccessResponse,
  type OpenQuestionsResponse,
  type PresenceResponse,
  type SetPersonRoleRequest,
  type SetThreadMachinesRequest,
  type SharedPlace,
  type ShareMachineRequest,
  type SharedThingsResponse,
} from "@bb/server-contract";
import { createPluginsArea } from "./plugins.js";
import type { DpopSigner } from "../dpop.js";
import {
  decimalQueryValue,
  signalRequestArgs,
  type CreateSdkAreaArgs,
} from "./common.js";

export type {
  AccessLogResponse,
  CreateInviteRequest,
  CreateInviteResponse,
  CurrentPersonResponse,
  Invite,
  InviteListResponse,
  InvitePreview,
  JoinResponse,
  PeopleResponse,
  Person,
  PlaceAccessResponse,
  PlaceSummary,
  PresenceResponse,
  SetPersonRoleRequest,
  SetThreadMachinesRequest,
  SharedPlace,
  ShareMachineRequest,
  SharedThingsResponse,
} from "@bb/server-contract";

export interface PeopleReadArgs {
  signal?: AbortSignal;
}

export interface JoinDeviceArgs {
  token: string;
  name: string;
  /** The name of the device in the list of signed-in devices. */
  label: string;
  signer: DpopSigner;
}

export interface ExperimentalPeopleArea {
  /** Everyone who uses this bb, and those who left. */
  list(args?: PeopleReadArgs): Promise<PeopleResponse>;
  me(args?: PeopleReadArgs): Promise<CurrentPersonResponse>;
  rename(args: { personId: string; name: string }): Promise<Person>;
  remove(args: { personId: string }): Promise<OperationResponse>;
  /** Who can reach a thread, a project or, with neither, the whole bb. */
  access(args?: SharedPlace & PeopleReadArgs): Promise<PlaceAccessResponse>;
  setRole(args: SetPersonRoleRequest): Promise<PlaceAccessResponse>;
  setPrivate(
    args: SharedPlace & { private: boolean },
  ): Promise<PlaceAccessResponse>;
  /**
   * Chooses the shared machines of a thread. Everyone who can write to it can
   * run commands on them, through its agents. Empty takes them all away.
   */
  setMachines(args: SetThreadMachinesRequest): Promise<PlaceAccessResponse>;
  listInvites(args?: PeopleReadArgs): Promise<InviteListResponse>;
  createInvite(args: CreateInviteRequest): Promise<CreateInviteResponse>;
  revokeInvite(args: { inviteId: string }): Promise<OperationResponse>;
  previewInvite(args: { token: string }): Promise<InvitePreview>;
  /** In a browser. The name is for someone who isn't signed in yet. */
  join(args: { token: string; name?: string }): Promise<JoinResponse>;
  /** For an app that keeps its own key, such as the CLI. */
  joinDevice(args: JoinDeviceArgs): Promise<JoinResponse>;
  log(
    args?: { before?: number; limit?: number } & PeopleReadArgs,
  ): Promise<AccessLogResponse>;
  /** Who has bb open now, and which threads. */
  presence(args?: PeopleReadArgs): Promise<PresenceResponse>;
  /** Questions and approvals that agents wait for, the oldest first. */
  questions(args?: PeopleReadArgs): Promise<OpenQuestionsResponse>;
  /** The machines and plugins that other people may use. */
  shared(args?: PeopleReadArgs): Promise<SharedThingsResponse>;
  /** `maxPermissionMode` limits agents that work for others too. Null takes it away. */
  shareMachine(
    args: { hostId: string } & ShareMachineRequest,
  ): Promise<OperationResponse>;
  writeNote(args: {
    threadId: string;
    text: string;
  }): Promise<OperationResponse>;
  setPluginAudience(args: {
    pluginId: string;
    audience: "owner" | "everyone";
  }): Promise<OperationResponse>;
}

export function createPeopleArea(
  args: CreateSdkAreaArgs,
): ExperimentalPeopleArea {
  const { transport } = args;
  const people = () => transport.api.v1.people;
  return {
    async list(input) {
      return peopleResponseSchema.parse(
        await transport.readJson(
          people().$get({}, ...signalRequestArgs(input?.signal)),
        ),
      );
    },
    async me(input) {
      return currentPersonResponseSchema.parse(
        await transport.readJson(
          people().me.$get({}, ...signalRequestArgs(input?.signal)),
        ),
      );
    },
    async rename({ name, personId }) {
      return personSchema.parse(
        await transport.readJson(
          people()[":id"].$patch({ param: { id: personId }, json: { name } }),
        ),
      );
    },
    async remove({ personId }) {
      return operationResponseSchema.parse(
        await transport.readJson(
          people()[":id"].$delete({ param: { id: personId } }),
        ),
      );
    },
    async access(input) {
      const { projectId, signal, threadId } = input ?? {};
      return placeAccessResponseSchema.parse(
        await transport.readJson(
          people().access.$get(
            { query: { projectId, threadId } },
            ...signalRequestArgs(signal),
          ),
        ),
      );
    },
    async setRole(input) {
      return placeAccessResponseSchema.parse(
        await transport.readJson(people().access.$put({ json: input })),
      );
    },
    async setPrivate(input) {
      return placeAccessResponseSchema.parse(
        await transport.readJson(people().private.$put({ json: input })),
      );
    },
    async setMachines(input) {
      return placeAccessResponseSchema.parse(
        await transport.readJson(people().machines.$put({ json: input })),
      );
    },
    async listInvites(input) {
      return inviteListResponseSchema.parse(
        await transport.readJson(
          people().invites.$get({}, ...signalRequestArgs(input?.signal)),
        ),
      );
    },
    async createInvite(input) {
      return createInviteResponseSchema.parse(
        await transport.readJson(people().invites.$post({ json: input })),
      );
    },
    async revokeInvite({ inviteId }) {
      return operationResponseSchema.parse(
        await transport.readJson(
          people().invites[":id"].$delete({ param: { id: inviteId } }),
        ),
      );
    },
    async previewInvite({ token }) {
      return invitePreviewSchema.parse(
        await transport.readJson(
          people().join.preview.$post({ json: { token } }),
        ),
      );
    },
    async join({ name, token }) {
      return joinResponseSchema.parse(
        await transport.readJson(
          people().join.$post({ json: { kind: "browser", token, name } }),
        ),
      );
    },
    async joinDevice({ label, name, signer, token }) {
      const url = new URL(
        "/api/v1/people/join",
        transport.baseUrl === ""
          ? globalThis.location.origin
          : transport.baseUrl,
      ).toString();
      const { createDpopProof } = await import("../dpop.js");
      const proof = await createDpopProof({ signer, method: "POST", url });
      return joinResponseSchema.parse(
        await transport.readJson(
          people().join.$post(
            { json: { kind: "device", token, name, label } },
            { headers: { dpop: proof } },
          ),
        ),
      );
    },
    async log(input) {
      const { before, limit, signal } = input ?? {};
      return accessLogResponseSchema.parse(
        await transport.readJson(
          people().log.$get(
            {
              query: {
                before: decimalQueryValue(before),
                limit: decimalQueryValue(limit),
              },
            },
            ...signalRequestArgs(signal),
          ),
        ),
      );
    },
    async presence(input) {
      return presenceResponseSchema.parse(
        await transport.readJson(
          people().presence.$get({}, ...signalRequestArgs(input?.signal)),
        ),
      );
    },
    async questions(input) {
      return openQuestionsResponseSchema.parse(
        await transport.readJson(
          people().questions.$get({}, ...signalRequestArgs(input?.signal)),
        ),
      );
    },
    async shared(input) {
      return sharedThingsResponseSchema.parse(
        await transport.readJson(
          people().shared.$get({}, ...signalRequestArgs(input?.signal)),
        ),
      );
    },
    async shareMachine({ hostId, ...change }) {
      return operationResponseSchema.parse(
        await transport.readJson(
          people().machines[":id"].$put({
            param: { id: hostId },
            json: change,
          }),
        ),
      );
    },
    async writeNote({ text, threadId }) {
      return createPluginsArea(args).callService({
        service: "bb--share",
        member: "sendMessage",
        input: { threadId, text },
        outputSchema: operationResponseSchema,
      });
    },
    async setPluginAudience({ audience, pluginId }) {
      return operationResponseSchema.parse(
        await transport.readJson(
          people().plugins[":id"].$put({
            param: { id: pluginId },
            json: { audience },
          }),
        ),
      );
    },
  };
}
