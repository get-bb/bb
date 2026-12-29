import {
  accessLevelSchema,
  accessLogActionSchema,
  accessRoleSchema,
  permissionModeSchema,
  pluginAudienceSchema,
} from "@bb/domain";
import { z } from "zod";
import {
  ACCESS_CREDENTIAL_LABEL_MAX_LENGTH,
  accessCredentialSchema,
} from "./access.js";

export const PERSON_NAME_MAX_LENGTH = 80;
export const INVITE_MAX_DAYS = 30;
export const INVITE_MAX_USES = 50;

/** Closes the websocket of someone whose rights changed. They connect again. */
export const ACCESS_CHANGED_CLOSE_CODE = 4403;
export const SHARING_OFF_ERROR_CODE = "sharing_off";
export const SHARING_NEEDS_SIGN_IN_ERROR_CODE = "sharing_needs_sign_in";
export const NOBODY_ELSE_HERE_ERROR_CODE = "nobody_else_here";
export const MACHINE_KEY_LIMITED_ERROR_CODE = "machine_key_limited";
export const INVITE_INVALID_ERROR_CODE = "invite_invalid";
export const INVITE_ALREADY_OWNER_ERROR_CODE = "invite_already_owner";

const personNameSchema = z.string().trim().min(1).max(PERSON_NAME_MAX_LENGTH);

export const personSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    isOwner: z.boolean(),
    /** When they left. Old messages keep their name. */
    removedAt: z.number().int().nullable(),
  })
  .strict();
export type Person = z.infer<typeof personSchema>;

export const peopleResponseSchema = z
  .object({ people: z.array(personSchema) })
  .strict();
export type PeopleResponse = z.infer<typeof peopleResponseSchema>;

export const currentPersonResponseSchema = z
  .object({
    /** Null for an agent that works for several people. */
    person: personSchema.nullable(),
    /** The role on the whole bb. Null for someone who was given a part of it. */
    role: accessRoleSchema.nullable(),
    /** Whether several people use this bb. */
    several: z.boolean(),
    sharing: z.enum(["on", "off", "needs-sign-in"]),
    mayInvite: z.boolean(),
  })
  .strict();
export type CurrentPersonResponse = z.infer<typeof currentPersonResponseSchema>;

export const renamePersonRequestSchema = z
  .object({ name: personNameSchema })
  .strict();
export type RenamePersonRequest = z.infer<typeof renamePersonRequestSchema>;

/** A thread, a project, or the whole bb when it names neither. */
export const sharedPlaceSchema = z
  .object({
    threadId: z.string().min(1).optional(),
    projectId: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    ({ projectId, threadId }) =>
      threadId === undefined || projectId === undefined,
    "Name a thread or a project, not both",
  );
export type SharedPlace = z.infer<typeof sharedPlaceSchema>;
const placeFields = {
  threadId: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
};
const onePlace = ({ projectId, threadId }: SharedPlace) =>
  threadId === undefined || projectId === undefined;
const ONE_PLACE = "Name a thread or a project, not both";

/** Machines for the agents of one thread, and of the threads under it. */
const threadHostIdsSchema = z.array(z.string().min(1)).max(100);
const machinesOnlyOnThreads = ({
  hostIds,
  threadId,
}: {
  hostIds?: string[];
  threadId?: string;
}) => hostIds === undefined || threadId !== undefined;
const MACHINES_ONLY_ON_THREADS =
  "Machines come only with a role on a thread. An Editor of a project or of the whole bb can use every shared machine.";

export const placeSummarySchema = z
  .object({
    level: accessLevelSchema,
    /** Empty for the whole bb. */
    id: z.string(),
    title: z.string(),
  })
  .strict();
export type PlaceSummary = z.infer<typeof placeSummarySchema>;

export const inviteSchema = z
  .object({
    id: z.string(),
    place: placeSummarySchema,
    role: accessRoleSchema,
    /** The machines that come with the role, for the agents of the thread. */
    hostIds: z.array(z.string()),
    note: z.string(),
    maxUses: z.number().int(),
    uses: z.number().int(),
    createdBy: z.string(),
    createdAt: z.number().int(),
    expiresAt: z.number().int(),
  })
  .strict();
export type Invite = z.infer<typeof inviteSchema>;

export const placeAccessResponseSchema = z
  .object({
    place: placeSummarySchema,
    /** What the caller may do here. */
    role: accessRoleSchema,
    private: z.boolean(),
    /** False for the whole bb, and for projects that hold everyone's own threads. */
    mayBePrivate: z.boolean(),
    people: z.array(
      z
        .object({
          personId: z.string(),
          role: accessRoleSchema,
          /** Given here, or what else gives them this role. */
          from: z.enum(["here", "owner", "maker", "parent", "project", "bb"]),
          /**
           * The machines that the agents of this thread keep while this person
           * can write to them. Only Admins of the thread see them.
           */
          machines: z.array(
            z
              .object({
                id: z.string(),
                name: z.string(),
                /** Came with the role on the thread, and can be taken away there. */
                given: z.boolean(),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
    invites: z.array(inviteSchema),
    /** How many threads come with this place. */
    threadCount: z.number().int(),
    /** Where an Editor's agents run commands. */
    machines: z.array(z.object({ id: z.string(), name: z.string() }).strict()),
    /** The machines that the caller can give with a role on this thread. */
    machinesToGive: z.array(
      z.object({ id: z.string(), name: z.string() }).strict(),
    ),
  })
  .strict();
export type PlaceAccessResponse = z.infer<typeof placeAccessResponseSchema>;

export const setPersonRoleRequestSchema = z
  .object({
    ...placeFields,
    personId: z.string().min(1),
    /** Null takes away what was given here. */
    role: accessRoleSchema.nullable(),
    /**
     * Shared machines that the agents of the thread may use although this person
     * can write to them. Left out, they stay as they are.
     */
    hostIds: threadHostIdsSchema.optional(),
  })
  .strict()
  .refine(onePlace, ONE_PLACE)
  .refine(machinesOnlyOnThreads, MACHINES_ONLY_ON_THREADS);
export type SetPersonRoleRequest = z.infer<typeof setPersonRoleRequestSchema>;

export const setPlacePrivateRequestSchema = z
  .object({ ...placeFields, private: z.boolean() })
  .strict()
  .refine(onePlace, ONE_PLACE);
export type SetPlacePrivateRequest = z.infer<
  typeof setPlacePrivateRequestSchema
>;

export const createInviteRequestSchema = z
  .object({
    ...placeFields,
    role: accessRoleSchema,
    /**
     * Shared machines that the agents of the thread may use although whoever
     * joins can write to them. None when left out.
     */
    hostIds: threadHostIdsSchema.optional(),
    /** Who it is for, for your own list. */
    note: z.string().trim().max(PERSON_NAME_MAX_LENGTH).optional(),
    maxUses: z.number().int().min(1).max(INVITE_MAX_USES).optional(),
    days: z.number().int().min(1).max(INVITE_MAX_DAYS).optional(),
  })
  .strict()
  .refine(onePlace, ONE_PLACE)
  .refine(machinesOnlyOnThreads, MACHINES_ONLY_ON_THREADS);
export type CreateInviteRequest = z.infer<typeof createInviteRequestSchema>;

export const createInviteResponseSchema = z
  .object({
    invite: inviteSchema,
    /** Shown once. bb keeps only its hash. */
    token: z.string(),
    /** The page that takes the invite, to put after an address of this bb. */
    path: z.string(),
  })
  .strict();
export type CreateInviteResponse = z.infer<typeof createInviteResponseSchema>;

export const inviteListResponseSchema = z
  .object({ invites: z.array(inviteSchema) })
  .strict();
export type InviteListResponse = z.infer<typeof inviteListResponseSchema>;

export const previewInviteRequestSchema = z
  .object({ token: z.string().min(1).max(200) })
  .strict();
export type PreviewInviteRequest = z.infer<typeof previewInviteRequestSchema>;

export const invitePreviewSchema = z
  .object({
    place: placeSummarySchema,
    role: accessRoleSchema,
    invitedBy: z.string(),
    expiresAt: z.number().int(),
    /** Who this browser is signed in as already. */
    signedInAs: personSchema.nullable(),
    /** The name on the bb account of someone new, through bb connect. */
    accountName: z.string().nullable(),
  })
  .strict();
export type InvitePreview = z.infer<typeof invitePreviewSchema>;

export const joinRequestSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("browser"),
      token: z.string().min(1).max(200),
      /** Left out by someone who is signed in already. */
      name: personNameSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("device"),
      token: z.string().min(1).max(200),
      name: personNameSchema.optional(),
      label: z.string().trim().min(1).max(ACCESS_CREDENTIAL_LABEL_MAX_LENGTH),
    })
    .strict(),
]);
export type JoinRequest = z.infer<typeof joinRequestSchema>;

export const joinResponseSchema = z
  .object({
    person: personSchema,
    place: placeSummarySchema,
    /** The new sign-in. Null for someone who was signed in already. */
    signIn: z
      .discriminatedUnion("kind", [
        z
          .object({
            kind: z.literal("browser"),
            credential: accessCredentialSchema,
          })
          .strict(),
        z
          .object({
            kind: z.literal("device"),
            credential: accessCredentialSchema,
            accessToken: z.string(),
            accessTokenExpiresAt: z.number().int(),
          })
          .strict(),
      ])
      .nullable(),
  })
  .strict();
export type JoinResponse = z.infer<typeof joinResponseSchema>;

export const accessLogQuerySchema = z
  .object({
    before: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();
export type AccessLogQuery = z.input<typeof accessLogQuerySchema>;

export const accessLogResponseSchema = z
  .object({
    entries: z.array(
      z
        .object({
          id: z.number().int(),
          at: z.number().int(),
          action: accessLogActionSchema,
          actor: personSchema.nullable(),
          subject: personSchema.nullable(),
          place: placeSummarySchema.nullable(),
          role: accessRoleSchema.nullable(),
          detail: z.string().nullable(),
        })
        .strict(),
    ),
    /** Pass it as `before` for the next page. */
    nextBefore: z.number().int().nullable(),
  })
  .strict();
export type AccessLogResponse = z.infer<typeof accessLogResponseSchema>;

export const presenceResponseSchema = z
  .object({
    people: z.array(
      z
        .object({
          personId: z.string(),
          /** The open threads that the caller can see too. */
          threadIds: z.array(z.string()),
        })
        .strict(),
    ),
  })
  .strict();
export type PresenceResponse = z.infer<typeof presenceResponseSchema>;

/** Questions and approvals that agents wait for. */
export const openQuestionsResponseSchema = z
  .object({
    questions: z.array(
      z
        .object({
          id: z.string(),
          threadId: z.string(),
          threadTitle: z.string(),
          projectId: z.string(),
          askedAt: z.number(),
          /** Who wrote the last message to the agent, or who made the thread. */
          personId: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export type OpenQuestionsResponse = z.infer<typeof openQuestionsResponseSchema>;

/** What other people may use besides threads and projects. */
export const sharedThingsResponseSchema = z
  .object({
    machines: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          /** Whose machine it is. Null for one that belongs to the bb. */
          ownerId: z.string().nullable(),
          shared: z.boolean(),
          /** The most that threads with other people in them may do there. */
          maxPermissionMode: permissionModeSchema.nullable(),
          mayChange: z.boolean(),
        })
        .strict(),
    ),
    /** Only the owner sees and changes these. */
    plugins: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          audience: pluginAudienceSchema,
        })
        .strict(),
    ),
  })
  .strict();
export type SharedThingsResponse = z.infer<typeof sharedThingsResponseSchema>;

export const shareMachineRequestSchema = z
  .object({
    shared: z.boolean().optional(),
    /** Null takes the limit for other people away. */
    maxPermissionMode: permissionModeSchema.nullable().optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "Say what to change: shared or maxPermissionMode",
  );
export type ShareMachineRequest = z.infer<typeof shareMachineRequestSchema>;

export const PEOPLE_NOTE_MAX_LENGTH = 10_000;

export const writePeopleNoteRequestSchema = z
  .object({
    threadId: z.string().min(1),
    text: z.string().trim().min(1).max(PEOPLE_NOTE_MAX_LENGTH),
  })
  .strict();
export type WritePeopleNoteRequest = z.infer<
  typeof writePeopleNoteRequestSchema
>;

export const setPluginAudienceRequestSchema = z
  .object({ audience: pluginAudienceSchema })
  .strict();
export type SetPluginAudienceRequest = z.infer<
  typeof setPluginAudienceRequestSchema
>;
