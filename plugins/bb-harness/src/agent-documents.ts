import { isDeepStrictEqual } from "node:util";
import { withAbortSignal } from "@earendil-works/chord/context";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import { defineDocFamily, type Conversation } from "@earendil-works/pi-durable";
import {
  agentDocumentName,
  type AgentDocument,
  type AgentDocuments,
} from "../agent-document-contract.js";
import { PI_CONTEXT } from "./harness.js";

const AgentState = defineDocFamily<{ value: JsonValue }, null>({
  kind: "bb.agent-state",
  scope: "conversation",
  history: "latest",
  fork: "initial",
  family: true,
  version: 1,
  initial: () => ({ value: null }),
  checkpointWhen: () => true,
});

function validate<T>(doc: AgentDocument<T>, input: unknown) {
  const json = copyJson(input);
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    throw new TypeError("Agent documents must be JSON objects");
  }
  const value = doc.schema.parse(copyJson(json));
  if (!isDeepStrictEqual(value, json)) {
    throw new TypeError(
      "Agent document schemas must validate without changing the value",
    );
  }
  return { json, value };
}

export function agentDocuments(
  conversation: Conversation,
  signal: AbortSignal,
): AgentDocuments {
  const context = withAbortSignal(signal, PI_CONTEXT);

  async function access<T>(doc: AgentDocument<T>, change?: (current: T) => T) {
    signal.throwIfAborted();
    const name = agentDocumentName.parse(doc.name);
    return conversation.commit(async (tx) => {
      const draft = await tx.doc(AgentState, conversation.id, name, null);
      signal.throwIfAborted();
      const current = validate(
        doc,
        draft.value === null ? doc.initial() : draft.value,
      );
      signal.throwIfAborted();
      const next = change ? validate(doc, change(current.value)) : current;
      signal.throwIfAborted();
      if (change || draft.value === null) draft.value = next.json;
      return next.value;
    }, context);
  }

  return {
    read: (doc) => access(doc),
    update: (doc, change) => access(doc, change),
  };
}
