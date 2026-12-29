import {
  accessLogQuerySchema,
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import { listOpenQuestions } from "@bb/db";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import { writePeopleNote } from "../services/threads/people-notes.js";
import {
  accessCookieName,
  getRequestAccess,
  isHttpsRequest,
  requestOrigin,
  requestUrlForDpop,
  type BbAccount,
  type RequestAccessReader,
} from "../request-access.js";
import { getTrustedRemoteAddress } from "../request-context.js";
import {
  getCaller,
  getCallerIfAny,
  requireOwner,
  viewDeps,
} from "../services/access/access-check.js";
import type { PeopleService } from "../services/access/people-service.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import type { ServerAppDeps } from "../types.js";
import { browserLabel, credentialResponse, setAccessCookie } from "./access.js";

/** The bb account of someone who isn't anybody here yet. */
function accountOf(context: RequestAccessReader): BbAccount | null {
  const access = getRequestAccess(context);
  return access.kind === "anonymous" ? (access.account ?? null) : null;
}

const done = { ok: true, progress: "complete" } as const;

export function registerPeopleRoutes(
  app: Hono,
  deps: Pick<ServerAppDeps, "access" | "config" | "db" | "hub">,
  people: PeopleService,
  plugins: Pick<
    PluginService,
    "getDisplayName" | "listAudiences" | "setAudience"
  >,
): void {
  const { del, get, patch, post, put } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.people;

  get(routes.list, (context) => context.json({ people: people.list() }));
  get(routes.me, (context) => context.json(people.me(getCaller(context))));
  get(routes.access, (context, query) =>
    context.json(people.access(getCaller(context), query)),
  );
  put(routes.setRole, (context, payload) =>
    context.json(people.setRole(getCaller(context), payload)),
  );
  put(routes.setPrivate, (context, payload) =>
    context.json(people.setPrivate(getCaller(context), payload)),
  );
  put(routes.setMachines, (context, payload) =>
    context.json(people.setMachines(getCaller(context), payload)),
  );
  get(routes.listInvites, (context) =>
    context.json({ invites: people.invites(getCaller(context)) }),
  );
  post(routes.createInvite, (context, payload) => {
    context.header("cache-control", "no-store");
    return context.json(people.invite(getCaller(context), payload));
  });
  del(routes.revokeInvite, (context) => {
    people.revokeInvite(getCaller(context), context.req.param("id"));
    return context.json(done);
  });
  get(routes.log, (context, query) =>
    context.json(
      people.log(getCaller(context), accessLogQuerySchema.parse(query)),
    ),
  );
  get(routes.presence, (context) =>
    context.json(people.presence(getCaller(context))),
  );

  get(routes.questions, (context) =>
    context.json({ questions: listOpenQuestions(viewDeps(context, deps).db) }),
  );

  post(routes.previewInvite, (context, { token }) => {
    context.header("cache-control", "no-store");
    return context.json(
      people.preview(token, getCallerIfAny(context), accountOf(context)),
    );
  });

  post(routes.join, (context, payload) => {
    context.header("cache-control", "no-store");
    const caller = getCallerIfAny(context);
    const account = accountOf(context);
    if (account !== null) {
      const joined = people.joinWithAccount(
        payload.token,
        payload.name,
        account,
      );
      // bb connect lets the account in from now on.
      context.header("x-bb-gate-joined", "1");
      return context.json({ ...joined, signIn: null });
    }
    if (caller !== null)
      return context.json({
        ...people.joinAs(payload.token, caller),
        signIn: null,
      });
    const remoteAddress = getTrustedRemoteAddress(context);
    const secureOnly = isHttpsRequest(context, remoteAddress);
    const origin = requestOrigin(context, remoteAddress);
    if (payload.kind === "browser")
      return context.json(
        people.joinNew(payload.token, payload.name, (join) => {
          const { credential, token } = deps.access.createBrowserSession({
            ...join(),
            label: browserLabel(context.req.header("user-agent")),
            origin,
            secureOnly,
          });
          setAccessCookie(
            context,
            accessCookieName(deps.config.serverPort),
            token,
            secureOnly,
          );
          return {
            kind: "browser" as const,
            credential: credentialResponse(credential, credential.id),
          };
        }),
      );
    return context.json(
      people.joinNew(payload.token, payload.name, (join) => {
        const result = deps.access.createDevice(
          {
            label: payload.label,
            origin,
            secureOnly,
            proof: {
              method: context.req.method,
              url: requestUrlForDpop(context, remoteAddress),
              proof: context.req.header("dpop"),
            },
          },
          join,
        );
        if (result.outcome === "invalid-proof")
          throw new ApiError(
            401,
            "invalid_dpop_proof",
            `A device sign-in needs a valid DPoP proof (${result.failure}).`,
          );
        return {
          kind: "device" as const,
          credential: credentialResponse(
            result.credential,
            result.credential.id,
          ),
          accessToken: result.token.accessToken,
          accessTokenExpiresAt: result.token.accessTokenExpiresAt,
        };
      }),
    );
  });

  get(routes.shared, (context) => {
    const caller = getCaller(context);
    return context.json({
      machines: people.machines(caller),
      plugins: caller.limited ? [] : plugins.listAudiences(),
    });
  });
  put(routes.shareMachine, (context, change) => {
    people.shareMachine(getCaller(context), context.req.param("id"), change);
    return context.json(done);
  });
  post(routes.writeNote, (context, { text, threadId }) => {
    const { principal } = getCaller(context);
    if (principal.kind !== "person")
      throw new ApiError(
        403,
        "access_denied",
        "Only people write to each other. An agent answers in its thread.",
      );
    writePeopleNote(deps, { senderUserId: principal.userId, text, threadId });
    return context.json(done);
  });
  put(routes.setPluginAudience, (context, { audience }) => {
    const caller = getCaller(context);
    requireOwner(caller);
    const id = context.req.param("id");
    if (!plugins.setAudience(id, audience))
      throw new ApiError(404, "plugin_not_found", "No plugin has that ID");
    people.recordAudience(caller, plugins.getDisplayName(id), audience);
    return context.json(done);
  });

  patch(routes.rename, (context, { name }) =>
    context.json(
      people.rename(getCaller(context), context.req.param("id"), name),
    ),
  );
  del(routes.remove, (context) => {
    people.remove(getCaller(context), context.req.param("id"));
    return context.json(done);
  });
}
