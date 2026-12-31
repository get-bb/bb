import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const SideChat = defineService("side-chat", {
  createSideChat: method({
    access: "everyone",
    input: z
      .object({
        sourceThreadId: z.string().trim().min(1),
        sourceSeqEnd: z.number().int().nonnegative().optional(),
        anchorText: z.string(),
      })
      .strict(),
    output: z.object({ threadId: z.string() }).strict(),
    alias: "createSideChat",
  }),
});
