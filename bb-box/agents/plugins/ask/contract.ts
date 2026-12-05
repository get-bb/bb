import { contract, op, Type } from "@bb-box/agents-plugin";

/** The action that answers a question by declining to: the last button, "Skip". */
export const DISMISS = "dismiss";

/** What a question's request carries in `data`, for an app that draws more than buttons. */
export type QuestionData = {
  /** The choices offered, in order. The action that picks one is its index, as a string. */
  choices: string[];
  /** Whether an answer in the person's own words is taken: the answer operation's `text`. */
  allowOther: boolean;
};

export const ask = contract("ask", {
  answer: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      /** The index of the choice picked, as a string, or `dismiss`. */
      action: Type.Optional(Type.String()),
      /** An answer in the person's own words, where the question takes one. It wins over `action`. */
      text: Type.Optional(Type.String()),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description:
      "Answer a question the agent asked. Anyone who can see the thread may.",
    doors: {
      http: { method: "POST", path: "/ask/:threadId/requests/:requestId" },
    },
  }),
});
