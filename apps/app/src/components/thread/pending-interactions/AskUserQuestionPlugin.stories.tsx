import { useEffect } from "react";
import { collectFixturePlugin } from "@/test/fixtures/plugin-context";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { PluginPendingInteractionComposer } from "@/components/plugin/PluginPendingInteractionComposer";
import { loadPluginAppDefinition } from "../../../../.ladle/plugin-app-module";

const { appContext, pendingInteractions } = collectFixturePlugin(
  "ask-user-question",
  await loadPluginAppDefinition(
    import.meta.glob<unknown>(
      "../../../../../../plugins/ask-user-question/app.tsx",
    ),
  ),
);

export default { title: "plugins/Question form" };

export function CompactQuestion() {
  useEffect(() => {
    setPluginSlotRegistrations(
      "ask-user-question",
      makePluginRegistrationSet({ appContext, pendingInteractions }),
    );
    return () => removePluginSlotRegistrations("ask-user-question");
  }, []);
  return (
    <div className="mx-auto flex min-h-[80vh] w-full max-w-3xl flex-col justify-end p-4">
      <PluginPendingInteractionComposer
        collapsedByDefault={false}
        interaction={{
          id: "question-demo",
          threadId: "thread-demo",
          createdAt: 1,
        }}
        origin="plugin"
        request={{
          pluginId: "ask-user-question",
          rendererId: "ask-user-question",
          title: "Which implementation path should I take?",
          data: {
            questions: [
              {
                id: "path",
                shortLabel: "Path",
                prompt: "Which implementation path should I take?",
                multiSelect: false,
                allowFreeText: true,
                options: [
                  {
                    value: "small",
                    label: "Small patch",
                    description: "Fix the active issue with minimal churn.",
                  },
                  {
                    value: "complete",
                    label: "Complete flow",
                    description: "Update the UI, tests, and stories together.",
                  },
                ],
              },
              {
                id: "notes",
                shortLabel: "Notes",
                prompt: "Anything else I should account for?",
                multiSelect: false,
                allowFreeText: true,
                options: [],
              },
            ],
          },
        }}
      />
    </div>
  );
}
