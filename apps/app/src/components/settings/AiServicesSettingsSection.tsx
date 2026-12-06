import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AiServiceSelection, AiTask, AiTextTask } from "@bb/domain";
import type {
  SetAiServiceSelectionRequest,
  SystemAiService,
  SystemAiServicesResponse,
  TestAiServiceResponse,
} from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import { SettingsSection } from "@bb/shared-ui/settings-section";
import { appToast } from "@/components/ui/app-toast";
import { StaticPlaceholder } from "@/components/ui/static-placeholder";
import { useSystemAiServices } from "@/hooks/queries/system-queries";
import { writeCachedAiServices } from "@/hooks/cache-owners/system-config-cache-owner";
import { sdk } from "@/lib/sdk";
import {
  ChoiceDropdownSetting,
  type ChoiceDropdownOption,
} from "@bb/shared-ui/settings-choice-dropdown";

type AiTaskTestResult = TestAiServiceResponse | { ok: false; message: string };

const AUTOMATIC_KEY = "automatic";
const OFF_KEY = "off";

interface AiTaskRow {
  task: AiTask;
  label: string;
  hint: string;
  offDescription: string;
  testTask: AiTextTask | null;
}

const AI_TASK_ROWS: readonly AiTaskRow[] = [
  {
    task: "thread-title",
    label: "Thread titles",
    hint: "Branch names follow the title.",
    offDescription: "Titles use the start of the prompt.",
    testTask: "thread-title",
  },
  {
    task: "commit-message",
    label: "Commit messages",
    hint: "Written when you use the Commit action.",
    offDescription: "Commits say “bb: automated commit”.",
    testTask: "commit-message",
  },
  {
    task: "voice",
    label: "Voice input",
    hint: "Transcribes the microphone in the composer.",
    offDescription: "Hides the microphone.",
    testTask: null,
  },
];

function serviceKey(service: Pick<SystemAiService, "id" | "pluginId">): string {
  return `service:${service.pluginId}:${service.id}`;
}

function selectionKey(selection: AiServiceSelection): string {
  return selection.mode === "service"
    ? serviceKey({ id: selection.serviceId, pluginId: selection.pluginId })
    : selection.mode;
}

export function automaticServiceFor(
  view: SystemAiServicesResponse,
  task: AiTask,
): SystemAiService | null {
  return (
    view.services
      .filter(
        (service) =>
          service.automaticRank !== null &&
          service.tasks.includes(task) &&
          service.status.ready,
      )
      .sort((a, b) => (a.automaticRank ?? 0) - (b.automaticRank ?? 0))[0] ??
    null
  );
}

function serviceDescription(service: SystemAiService): string {
  return service.status.ready
    ? `From the ${service.pluginId} plugin.`
    : service.status.message;
}

export function aiTaskOptions(
  view: SystemAiServicesResponse,
  row: AiTaskRow,
): ChoiceDropdownOption[] {
  const automatic = automaticServiceFor(view, row.task);
  return [
    {
      key: AUTOMATIC_KEY,
      title: "Automatic",
      description:
        automatic === null
          ? "Nothing bb ships is ready right now."
          : `Currently using ${automatic.displayName}.`,
    },
    ...view.services
      .filter((service) => service.tasks.includes(row.task))
      .map((service) => ({
        key: serviceKey(service),
        title: service.displayName,
        description: serviceDescription(service),
      })),
    { key: OFF_KEY, title: "Off", description: row.offDescription },
  ];
}

function selectionFromKey(
  view: SystemAiServicesResponse,
  key: string,
): AiServiceSelection | null {
  if (key === AUTOMATIC_KEY) return { mode: "automatic" };
  if (key === OFF_KEY) return { mode: "off" };
  const service = view.services.find(
    (candidate) => serviceKey(candidate) === key,
  );
  return service === undefined
    ? null
    : { mode: "service", pluginId: service.pluginId, serviceId: service.id };
}

function rowStatus(view: SystemAiServicesResponse, row: AiTaskRow): string {
  const selection = view.selections[row.task];
  if (selection.mode === "off") return row.offDescription;
  if (selection.mode === "automatic") {
    const automatic = automaticServiceFor(view, row.task);
    return automatic === null
      ? "Nothing is ready, so bb falls back."
      : `Using ${automatic.displayName}.`;
  }
  const service = view.services.find(
    (candidate) =>
      candidate.id === selection.serviceId &&
      candidate.pluginId === selection.pluginId,
  );
  if (service === undefined) {
    return `The ${selection.pluginId} plugin is not loaded.`;
  }
  return service.status.ready
    ? `Using ${service.displayName}.`
    : service.status.message;
}

function testResultText(testResult: AiTaskTestResult): string {
  return testResult.ok
    ? `Test: “${testResult.text}” from ${testResult.displayName} in ${testResult.durationMs} ms.`
    : `Test failed: ${testResult.message}`;
}

function AiTaskDescription({
  hint,
  status,
  testResult,
}: {
  hint: string;
  status: string | null;
  testResult: AiTaskTestResult | undefined;
}) {
  return (
    <>
      <span className="block">{hint}</span>
      <span className="block truncate" title={status ?? undefined}>
        {status ?? (
          <StaticPlaceholder className="inline-block h-2.5 w-28 rounded-sm align-middle" />
        )}
      </span>
      {testResult === undefined ? null : (
        <span className="block">{testResultText(testResult)}</span>
      )}
    </>
  );
}

export function AiServicesSettingsSection() {
  const queryClient = useQueryClient();
  const aiServicesQuery = useSystemAiServices();
  const [testResults, setTestResults] = useState<
    Partial<Record<AiTextTask, AiTaskTestResult>>
  >({});
  const select = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (request: SetAiServiceSelectionRequest) =>
      sdk.system.setAiServiceSelection(request),
    onSuccess: (view) => {
      writeCachedAiServices(queryClient, view);
    },
    onError: (error) => {
      appToast.error("Changing the AI service failed", {
        description: error instanceof Error ? error.message : undefined,
      });
    },
  });
  const test = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (task: AiTextTask) => sdk.system.testAiService({ task }),
    onSuccess: (result, task) => {
      setTestResults((current) => ({ ...current, [task]: result }));
    },
    onError: (error, task) => {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "The request failed";
      setTestResults((current) => ({
        ...current,
        [task]: { ok: false, message },
      }));
    },
  });

  const view = aiServicesQuery.data;
  const isRemembered = aiServicesQuery.isPlaceholderData;
  const testButton = (row: AiTaskRow, disabled: boolean) => {
    const task = row.testTask;
    if (task === null) return null;
    return (
      <Button
        variant="ghost"
        size="sm"
        aria-label={`Test ${row.label.toLowerCase()}`}
        disabled={disabled}
        onClick={() => test.mutate(task)}
      >
        {test.isPending && test.variables === task ? "Testing…" : "Test"}
      </Button>
    );
  };
  return (
    <SettingsSection
      title="AI services"
      description="Choose services for thread titles, commit messages, and voice input. Automatic prefers bb cloud, then other available services. A service you choose stays selected."
    >
      <div className="space-y-5">
        {AI_TASK_ROWS.map((row) => {
          if (view === undefined) {
            return (
              <ChoiceDropdownSetting
                key={row.task}
                label={row.label}
                description={
                  <AiTaskDescription
                    hint={row.hint}
                    status={null}
                    testResult={undefined}
                  />
                }
                triggerAriaLabel={row.label}
                options={[]}
                selected={{ key: AUTOMATIC_KEY, title: "Loading" }}
                onSelect={() => undefined}
                disabled
              >
                {testButton(row, true)}
              </ChoiceDropdownSetting>
            );
          }
          const options = aiTaskOptions(view, row);
          const key = selectionKey(view.selections[row.task]);
          const selected = options.find((option) => option.key === key) ?? {
            key,
            title: "Unavailable plugin",
          };
          const testTask = row.testTask;
          return (
            <ChoiceDropdownSetting
              key={row.task}
              label={row.label}
              description={
                <AiTaskDescription
                  hint={row.hint}
                  status={rowStatus(view, row)}
                  testResult={
                    testTask === null ? undefined : testResults[testTask]
                  }
                />
              }
              triggerAriaLabel={row.label}
              options={options}
              selected={selected}
              disabled={select.isPending || isRemembered}
              onSelect={(nextKey) => {
                const selection = selectionFromKey(view, nextKey);
                if (selection === null) return;
                setTestResults((current) => {
                  if (testTask === null) return current;
                  const rest = { ...current };
                  delete rest[testTask];
                  return rest;
                });
                select.mutate({ task: row.task, selection });
              }}
            >
              {testButton(row, test.isPending || isRemembered)}
            </ChoiceDropdownSetting>
          );
        })}
      </div>
    </SettingsSection>
  );
}
