import { createHmac, timingSafeEqual } from "node:crypto";
import { getThread, type DbConnection } from "@bb/db";
import { readOrCreateSecretFile } from "@bb/secret-storage";

const THREAD_TOKEN_KEY_FILE_NAME = "thread-token-key";
const THREAD_TOKEN_PREFIX = "bbt_";

export interface ThreadTokens {
  issue(threadId: string): string;
  verify(args: { threadId: string; token: string }): boolean;
}

interface CreateThreadTokensArgs {
  dataDir: string;
  db: DbConnection;
}

export async function createThreadTokens(
  args: CreateThreadTokensArgs,
): Promise<ThreadTokens> {
  const key = Buffer.from(
    await readOrCreateSecretFile({
      bytes: 32,
      dataDir: args.dataDir,
      encoding: "hex",
      fileName: THREAD_TOKEN_KEY_FILE_NAME,
    }),
    "hex",
  );
  const issue = (threadId: string): string =>
    `${THREAD_TOKEN_PREFIX}${createHmac("sha256", key)
      .update(threadId)
      .digest("base64url")}`;
  return {
    issue,
    verify: ({ threadId, token }) => {
      const expected = Buffer.from(issue(threadId));
      const presented = Buffer.from(token);
      if (
        presented.length !== expected.length ||
        !timingSafeEqual(presented, expected)
      ) {
        return false;
      }
      const thread = getThread(args.db, threadId);
      return (
        thread !== null &&
        thread.archivedAt === null &&
        thread.deletedAt === null
      );
    },
  };
}
