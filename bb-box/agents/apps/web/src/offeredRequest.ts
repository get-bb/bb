// agents: what of a request a person is offered. A skill for the whole workspace is the server
// owner's to approve (`skills.answer` refuses anyone else's yes): a member is offered only to
// decline it, in a thread of their own.
import type { PendingRequest } from "@bb-box/agents-protocol";
import { frame, inFrame } from "./frame";

/** Whether the signed-in person is the server's owner (outside the frame, a test's: yes). */
const isServerOwner = () => !inFrame() || frame().me.role === "owner";

export function offeredRequest(request: PendingRequest): PendingRequest {
  if (
    request.plugin !== "skills" ||
    request.kind !== "skill-approval" ||
    request.actions === undefined ||
    isServerOwner()
  )
    return request;
  return {
    ...request,
    actions: request.actions.filter((action) => action.id !== "approve"),
  };
}
