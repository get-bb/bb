import { useMemo, useState } from "react";
import { Interactions } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import type {
  PendingInteractionProps,
  PendingInteractionView,
} from "@get-bb/plugin/ui";
import { Button } from "@/components/ui/button";
import { QuestionForm } from "@/components/ui/question-form";
import {
  question,
  type InteractionPayload,
  type InteractionResponse,
} from "./src/contracts.js";

type Props = Pick<PendingInteractionProps, "cancel"> & {
  interaction: Omit<PendingInteractionView, "payload"> & {
    payload: InteractionPayload;
  };
  submit(value: InteractionResponse): Promise<void>;
};
function InvalidQuestion({ cancel }: Pick<Props, "cancel">) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        This question could not be displayed.
      </p>
      <Button
        type="button"
        variant="outline"
        onClick={() => void cancel().catch(() => {})}
      >
        Cancel
      </Button>
    </div>
  );
}
function AskUserQuestionInteraction({ interaction, submit, cancel }: Props) {
  const questions = useMemo(
    () =>
      interaction.payload.questions.map((item) => ({
        ...item,
        required: true,
      })),
    [interaction.payload],
  );
  const [busy, setBusy] = useState(false);
  return (
    <QuestionForm
      key={interaction.id}
      draftKey={interaction.threadId + ":" + interaction.id}
      questions={questions}
      disabled={busy}
      cancelDisabled={busy}
      onSubmit={(answers) => {
        setBusy(true);
        return submit({ answers }).finally(() => setBusy(false));
      }}
      onCancel={cancel}
    />
  );
}
export default definePlugin({
  inject: [Interactions],
  apply(ctx) {
    ctx.interactions.render(question, {
      component: AskUserQuestionInteraction,
      invalid: InvalidQuestion,
    });
  },
});
