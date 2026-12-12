import { useMemo, useState } from "react";
import { defineComponent } from "@get-bb/plugin-sdk/next";
import type { InteractionProps } from "@get-bb/plugin-sdk/next/app";
import { Button } from "@/components/ui/button";
import { QuestionForm } from "@/components/ui/question-form";
import { question } from "./src/contracts.js";

type Props = InteractionProps<typeof question>;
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
export default defineComponent({
  runtime: "app",
  inject: ["slots"],
  apply(ctx) {
    ctx.slots.register(question, {
      component: AskUserQuestionInteraction,
      invalid: InvalidQuestion,
    });
  },
});
