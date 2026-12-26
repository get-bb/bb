import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

const claimOutcomeSchema = z.enum(["show", "wait", "done"]);
export type ClaimOutcome = z.infer<typeof claimOutcomeSchema>;

export const GitHubStar = defineService("github-star", {
  claim: method({
    output: z.object({ outcome: claimOutcomeSchema }).strict(),
    alias: "claim",
  }),
});
