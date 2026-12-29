import type { ThreadActivityPlan } from "@get-bb/plugin/bb-only";
import { CollapsibleStackCard } from "@get-bb/plugin/ui";

export function ThreadPromptModeCard({
  plan,
}: {
  plan: ThreadActivityPlan | null;
}) {
  if (plan === null) return null;
  const promptText = plan.prompt.trim();
  return (
    <CollapsibleStackCard
      label="Plan"
      title="Plan"
      icon="ListTodo"
      isActive
      dismiss={{
        label: "Exit plan mode",
        failureMessage: "Failed to exit Plan mode.",
        onDismiss: plan.exit,
      }}
    >
      <div className="px-3 pb-2.5 pt-2">
        <p
          className="whitespace-pre-wrap text-xs leading-relaxed text-foreground/90"
          title={promptText}
        >
          {promptText.length > 0 ? promptText : "No prompt text."}
        </p>
      </div>
    </CollapsibleStackCard>
  );
}
