import {
  getPerson,
  hasOtherAuthor,
  hasOtherPeople,
  type DbQueryConnection,
} from "@bb/db";
import type { PromptInput } from "@bb/domain";
import type { PromptWithGroups } from "./deferred-first-turn-context.js";
import { addMissedNotes } from "./people-notes.js";

/**
 * Tells the agent who wrote a message, once somebody else wrote in the thread
 * too. It goes after the message: hidden text before one is kept when the
 * message is edited, and a slash command has to come first.
 */
export function addSenderName(
  db: DbQueryConnection,
  args: {
    prompt: PromptWithGroups;
    senderUserId: string | null;
    threadId: string;
  },
): PromptWithGroups {
  const { senderUserId, threadId } = args;
  if (senderUserId === null || !hasOtherPeople(db)) return args.prompt;
  const prompt = addMissedNotes(db, threadId, args.prompt);
  const first = prompt.input.find(({ type }) => type === "text");
  if (first?.type !== "text" || first.text.trimStart().startsWith("/"))
    return prompt;
  if (!hasOtherAuthor(db, { threadId, userId: senderUserId })) return prompt;
  const name = getPerson(db, senderUserId)?.displayName;
  if (name === undefined) return prompt;
  const note: PromptInput = {
    type: "text",
    text: `[bb: ${name.replace(/[[\]\s]+/gu, " ").trim()} wrote the message above]`,
    mentions: [],
    visibility: "agent-only",
  };
  return {
    input: [...prompt.input, note],
    ...(prompt.inputGroups === undefined
      ? {}
      : {
          inputGroups: prompt.inputGroups.map((group, index, groups) =>
            index === groups.length - 1 ? [...group, note] : group,
          ),
        }),
  };
}
