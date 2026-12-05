import { EnvironmentId } from "@bb-box/agents-shared/types";

/**
 * Some contracts schemas still carry an environment id: thread mentions in a message's context,
 * copied composer context, saved upload references. The server and tabs on older builds read
 * those, so the web writes the id it always wrote. Nothing in the web reads it back.
 */
export const WIRE_ENVIRONMENT_ID = EnvironmentId.make("primary");
