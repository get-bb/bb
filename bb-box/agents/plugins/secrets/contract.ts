import { contract, op, service, Type } from "@bb-box/agents-plugin";
import type { SecretField } from "@bb-box/agents-protocol";

export type { SecretField };

/** The action that answers a request for secrets by not giving them. */
export const DECLINE = "decline";

/** What a request for secrets carries in `data`: everything the form is drawn from. */
export type SecretRequestData = {
  /** One input per field, in order. `name` is the key of its value in the answer's `values`. */
  fields: SecretField[];
  /** The dotenv file the values are saved to, as an absolute path on the machine. */
  file: string;
  /** The machine that file is on, by name. */
  machine: string;
  /** What the secrets are for, in the agent's words. */
  purpose: string | null;
  /**
   * Whether the form offers "keep in my credentials": there is a store to keep them in. It is
   * offered to the thread's owner, on unless they switch it off, and to nobody else.
   */
  keep: boolean;
};

export const secrets = contract("secrets", {
  answer: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    // What is typed is written to the file and nowhere else: the audit log keeps "[secret]".
    secret: ["values"],
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      /** `decline`: the person chose not to give them. */
      action: Type.Optional(Type.Literal("decline")),
      /** A value for every field of the request, by the field's name. */
      values: Type.Optional(Type.Record(Type.String(), Type.String())),
      /**
       * Keep them in the answerer's stored credentials too, as environment variables every
       * sandbox of their threads is given. Absent: kept, when the thread's owner answers.
       * Only the owner's are ever kept: it is their store.
       */
      keep: Type.Optional(Type.Boolean()),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description:
      "Give the secrets the agent asked for, or decline to. Anyone who may write in the thread may.",
    doors: {
      http: { method: "POST", path: "/secrets/:threadId/requests/:requestId" },
    },
  }),
  /**
   * Whoever keeps what was typed beyond the file it was asked for: the credential store, where
   * there is one. It answers with the names it kept, and with none for a person whose store
   * is not this thread's to fill.
   */
  keeper: service<
    (given: {
      by: string;
      values: Readonly<Record<string, string>>;
    }) => Promise<string[]>
  >({ description: "Keeps a typed secret in its person's stored credentials" }),
});
