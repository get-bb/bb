import { resolvePlanFollowUpSubmission } from "../../proposedPlan";
import { serializeLegacyContextMessage } from "@do-code/shared/composerContextLegacySend";
import { describe, expect, it } from "vite-plus/test";
import { formatInlineContextReference } from "~/lib/composerContextReferences";
import { buildMessageContext, reviewCommentContextReference } from "~/lib/composerContextRecords";

import { buildPullRequestReferenceContext } from "./pullRequestDetail.logic";

describe("asking about a change rather than working on it", () => {
  const base = {
    number: 42,
    title: "Add the pull requests page",
    url: "https://github.com/acme/widgets/pull/42",
    headBranch: "feat/page",
    baseBranch: "main",
    state: "open" as const,
    isDraft: false,
  };

  it.each(["", "Please consider "])("preserves PR plan feedback with prose %j", (prose) => {
    const comment = buildPullRequestReferenceContext(base);
    const draftText = prose + formatInlineContextReference(reviewCommentContextReference(comment));
    const submission = resolvePlanFollowUpSubmission({ draftText, planMarkdown: "# Plan" });
    const context = buildMessageContext({
      terminalContexts: [],
      previewAnnotations: [],
      reviewComments: [comment],
    });
    expect(submission).toEqual({ text: draftText, interactionMode: "plan" });
    expect(context?.records[0]).toMatchObject({ pullRequest: base });
    const legacyText = serializeLegacyContextMessage({
      text: submission.text,
      records: context!.records,
    });
    expect(legacyText).toContain(base.url);
    expect(legacyText).toContain(prose);
    expect(legacyText).not.toContain("PLEASE IMPLEMENT THIS PLAN");
    expect(legacyText).not.toContain("do-code-context://");
  });

  it("builds a neutral composer reference without prescribing an action", () => {
    const context = buildPullRequestReferenceContext(base);

    expect(context.pullRequest).toEqual(expect.objectContaining({ number: 42, state: "open" }));
    expect(context.text).toContain("https://github.com/acme/widgets/pull/42");
    expect(context.text).not.toContain("Do not change any code");
    expect(context.text).not.toContain("Walk through this pull request");
  });

  it("gives the same number in another repository its own chip", () => {
    const fork = { ...base, url: "https://github.com/someone/widgets/pull/42" };
    expect(buildPullRequestReferenceContext(fork).id).not.toBe(
      buildPullRequestReferenceContext(base).id,
    );
  });
});
