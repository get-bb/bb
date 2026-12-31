import { hostDaemonOnlineRpcCommandSchema } from "@bb/host-daemon-contract";
import { z } from "zod";
import type { CommandOf } from "./command-dispatch-support.js";

export type FolderWalkCommand = CommandOf<
  | "host.discover_repos"
  | "host.find_git_repos"
  | "host.list_files"
  | "host.list_paths"
>;

export const folderWalkRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("walk"),
    id: z.number(),
    command: hostDaemonOnlineRpcCommandSchema,
  }),
  z.object({ type: z.literal("cancel"), id: z.number() }),
]);

export const folderWalkReplySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("done"), id: z.number(), result: z.unknown() }),
  z.object({
    type: z.literal("failed"),
    id: z.number(),
    code: z.string(),
    message: z.string(),
    expected: z.boolean(),
  }),
  z.object({ type: z.literal("stuck") }),
]);

export type FolderWalkRequest = z.input<typeof folderWalkRequestSchema>;
export type FolderWalkReply = z.input<typeof folderWalkReplySchema>;
