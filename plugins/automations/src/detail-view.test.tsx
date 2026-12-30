// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PermissionModePickerProps,
  ProviderModelPickerProps,
} from "@get-bb/plugin/ui";
import { installTestPluginRuntime } from "@get-bb/plugin/bb-only/testing/app";
import type {
  AgentExecutionUpdate,
  AutomationDetailResponse,
} from "./schemas.js";
import { AutomationDetailView as AutomationDetailViewBase } from "../detail-view.js";

vi.mock("@get-bb/plugin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@get-bb/plugin")>();
  return {
    ...actual,
    Composer: {
      ...actual.Composer,
      ProviderModelPicker: ({
        value,
        onChange,
        routing,
        allowProviderChange,
        disabled,
      }: ProviderModelPickerProps) => (
        <button
          type="button"
          data-testid="bb-provider-model-picker"
          data-routing-kind={routing?.kind ?? "primary"}
          data-routing-id={
            routing === undefined
              ? ""
              : routing.kind === "host"
                ? routing.hostId
                : routing.kind === "environment"
                  ? routing.environmentId
                  : routing.projectId
          }
          data-provider-change-allowed={
            allowProviderChange === false ? "false" : "true"
          }
          disabled={disabled}
          onClick={() =>
            onChange({
              providerId: "claude",
              model: "claude-sonnet-5",
              reasoningLevel: "high",
              serviceTier: "fast",
            })
          }
        >
          {value.providerId === "claude" ? "Claude" : value.providerId} ·{" "}
          {value.model === "claude-opus-5" ? "Opus 5" : value.model} ·{" "}
          {value.reasoningLevel}
        </button>
      ),
      PermissionModePicker: ({
        providerId,
        value,
        onChange,
        routing,
        disabled,
      }: PermissionModePickerProps) => (
        <button
          type="button"
          aria-label="Permission mode"
          data-testid="bb-permission-mode-picker"
          data-provider-id={providerId}
          data-routing-kind={routing?.kind ?? "primary"}
          data-routing-id={routing?.kind === "project" ? routing.projectId : ""}
          disabled={disabled}
          onClick={() => onChange(value === "full" ? "auto" : "full")}
        >
          {value === "accept-edits"
            ? "Accept Edits"
            : value === "auto"
              ? "Approve for me"
              : "Full Access"}
        </button>
      ),
    },
  };
});

installTestPluginRuntime();

afterEach(cleanup);

function renderedRecipe(container: HTMLElement): Array<[string, string]> {
  return [...container.querySelectorAll("[data-resource-detail-section]")].map(
    (section) => [
      section.getAttribute("data-resource-detail-section") ?? "",
      section.querySelector("h2")?.textContent ?? "",
    ],
  );
}

const AUTOMATION: AutomationDetailResponse = {
  id: "auto_1",
  projectId: "proj_personal",
  name: "Nightly digest",
  enabled: true,
  trigger: { triggerType: "schedule", cron: "0 9 * * *", timezone: "UTC" },
  execution: {
    mode: "agent",
    prompt: "Summarize yesterday's commits.",
    providerId: "claude",
    model: "claude-opus-5",
    reasoningLevel: "medium",
    permissionMode: "auto",
    environment: { type: "host", workspace: { type: "personal" } },
  },
  origin: "human",
  createdByThreadId: null,
  nextRunAt: 1_800_000_000_000,
  lastRunAt: null,
  runCount: 0,
  lastRunStatus: null,
  lastRunThreadId: null,
  lastError: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

const REUSE_ENVIRONMENT_EXECUTION = {
  mode: "agent",
  prompt: "Summarize the inbox",
  providerId: "codex",
  model: "gpt-5.6-codex",
  reasoningLevel: "medium",
  permissionMode: "accept-edits",
  environment: { type: "reuse", environmentId: "env_test" },
} satisfies AutomationDetailResponse["execution"];

const REUSE_ENVIRONMENT_AUTOMATION: AutomationDetailResponse = {
  ...AUTOMATION,
  execution: REUSE_ENVIRONMENT_EXECUTION,
};

const NO_RUNS = {
  runs: [],
  nextCursor: null,
  loading: false,
  loadingMore: false,
  error: null,
  loadMore: () => {},
  retry: () => {},
};

type TestAutomationDetailProps = Omit<
  ComponentProps<typeof AutomationDetailViewBase>,
  "editing" | "onCancelEdit" | "onUpdateAgent"
> &
  Partial<
    Pick<
      ComponentProps<typeof AutomationDetailViewBase>,
      "editing" | "onCancelEdit" | "onUpdateAgent"
    >
  >;

function AutomationDetailView({
  editing = false,
  onCancelEdit = () => {},
  onUpdateAgent = async () => {},
  ...props
}: TestAutomationDetailProps) {
  return (
    <AutomationDetailViewBase
      {...props}
      editing={editing}
      onCancelEdit={onCancelEdit}
      onUpdateAgent={onUpdateAgent}
    />
  );
}

describe("Automation detail recipe", () => {
  it("keeps Definition ahead of Runs, including with no runs yet", async () => {
    const updateAgent = vi.fn(async (_update: AgentExecutionUpdate) => {});
    function Harness() {
      const [editing, setEditing] = useState(false);
      return (
        <AutomationDetailView
          automation={AUTOMATION}
          projectLabel="Personal"
          runsState={{
            runs: [],
            nextCursor: null,
            loading: false,
            loadingMore: false,
            error: null,
            loadMore: () => {},
            retry: () => {},
          }}
          actionPending={false}
          editing={editing}
          onUpdateAgent={async (update) => {
            await updateAgent(update);
            setEditing(false);
          }}
          onToggle={() => {}}
          onEdit={() => setEditing(true)}
          onCancelEdit={() => setEditing(false)}
          onRunNow={() => {}}
          onDelete={() => {}}
          onOpenThread={() => {}}
        />
      );
    }
    const { container } = render(<Harness />);

    const recipe = renderedRecipe(container);
    expect(recipe.map(([kind]) => kind)).toEqual(["definition", "activity"]);
    expect(recipe.at(-1)?.[1]).toBe("Runs");
    expect(screen.getByRole("img", { name: "Project: Personal" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Schedule" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Next run" })).toBeTruthy();
    expect(screen.queryByText("Next run:")).toBeNull();

    const emptyRuns = screen
      .getByText("No runs yet.")
      .closest('[data-automation-runs-state="empty"]') as HTMLElement;
    expect(emptyRuns).not.toBeNull();

    const savedPrompt = screen.getByRole("textbox", { name: "Saved prompt" });
    expect(savedPrompt.getAttribute("aria-readonly")).toBe("true");
    expect(savedPrompt.getAttribute("aria-disabled")).toBe("true");
    const readOnlyPromptShell = container.querySelector(
      '[data-automation-prompt-readonly-shell=""]',
    ) as HTMLElement;
    expect(readOnlyPromptShell.contains(savedPrompt)).toBe(true);
    expect(savedPrompt.textContent).toBe("Summarize yesterday's commits.");
    expect(screen.queryByRole("button", { name: "Save Prompt" })).toBeNull();
    const disabledModelSelector = container.querySelector(
      '[data-testid="bb-provider-model-picker"]',
    ) as HTMLButtonElement;
    const disabledPermissionSelector = container.querySelector(
      '[data-testid="bb-permission-mode-picker"]',
    ) as HTMLButtonElement;
    expect(disabledModelSelector.disabled).toBe(true);
    expect(disabledPermissionSelector.disabled).toBe(true);
    expect(readOnlyPromptShell.contains(disabledModelSelector)).toBe(true);
    expect(readOnlyPromptShell.contains(disabledPermissionSelector)).toBe(true);
    const readOnlyPromptFooter = container.querySelector(
      '[data-automation-prompt-footer=""]',
    ) as HTMLElement;
    expect(readOnlyPromptShell.contains(readOnlyPromptFooter)).toBe(true);
    const editButton = screen.getByRole("button", { name: "Edit prompt" });
    expect(editButton.querySelector('[data-icon="Edit"]')).not.toBeNull();
    fireEvent.pointerMove(editButton);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Edit prompt",
    );

    fireEvent.click(editButton);

    const promptContent = screen.getByRole("textbox", {
      name: "Automation prompt",
    }) as HTMLTextAreaElement;
    const promptPanel = promptContent.closest("form") as HTMLElement;
    expect(
      container.querySelector('[data-automation-prompt-readonly-shell=""]'),
    ).toBeNull();
    expect(promptContent.value).toBe("Summarize yesterday's commits.");
    expect(promptContent.readOnly).toBe(false);
    const promptActionRow = container.querySelector(
      '[data-automation-prompt-action-row=""]',
    ) as HTMLElement;
    expect(promptPanel.contains(promptActionRow)).toBe(true);
    const promptFooter = container.querySelector(
      '[data-automation-prompt-footer=""]',
    ) as HTMLElement;
    expect(promptFooter.textContent).toContain("Personal folder");
    expect(
      promptFooter.querySelector('[title="Environment: Personal folder"]'),
    ).not.toBeNull();
    expect(promptFooter.textContent).toContain("Approve for me");
    expect(
      promptFooter.querySelectorAll('[data-option-display=""]'),
    ).toHaveLength(1);
    const accessSelector = promptFooter.querySelector(
      '[data-testid="bb-permission-mode-picker"]',
    ) as HTMLButtonElement;
    expect(accessSelector.disabled).toBe(false);
    expect(accessSelector.getAttribute("aria-label")).toBe("Permission mode");
    expect(promptPanel.textContent).toContain("Opus 5");
    expect(promptPanel.textContent).toContain("Claude");
    const modelSelector = promptPanel.querySelector(
      '[data-testid="bb-provider-model-picker"]',
    ) as HTMLButtonElement;
    expect(modelSelector.disabled).toBe(false);
    expect(modelSelector.textContent).toContain("medium");
    const savePrompt = screen.getByRole("button", { name: "Save Prompt" });
    expect(promptPanel.contains(savePrompt)).toBe(true);
    expect(savePrompt.querySelector('[data-icon="Check"]')).not.toBeNull();
    expect((savePrompt as HTMLButtonElement).disabled).toBe(true);
    const cancelEditing = screen.getByRole("button", { name: "Cancel" });
    expect((cancelEditing as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(cancelEditing);
    expect(
      await screen.findByRole("textbox", { name: "Saved prompt" }),
    ).toBeTruthy();
    expect(updateAgent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Edit prompt" }));
    const reopenedPrompt = screen.getByRole("textbox", {
      name: "Automation prompt",
    }) as HTMLTextAreaElement;
    const reopenedPanel = reopenedPrompt.closest("form") as HTMLElement;
    const reopenedModelSelector = reopenedPanel.querySelector(
      '[data-testid="bb-provider-model-picker"]',
    ) as HTMLButtonElement;
    const reopenedAccessSelector = container.querySelector(
      '[data-testid="bb-permission-mode-picker"]',
    ) as HTMLButtonElement;
    const reopenedSavePrompt = screen.getByRole("button", {
      name: "Save Prompt",
    });
    fireEvent.change(reopenedPrompt, {
      target: { value: "Summarize the last two days." },
    });
    fireEvent.click(reopenedModelSelector);
    fireEvent.click(reopenedAccessSelector);
    expect((reopenedSavePrompt as HTMLButtonElement).disabled).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(reopenedSavePrompt);
    expect(updateAgent).toHaveBeenCalledWith({
      prompt: "Summarize the last two days.",
      providerId: "claude",
      model: "claude-sonnet-5",
      reasoningLevel: "high",
      serviceTier: "fast",
      permissionMode: "full",
    });
    expect(
      await screen.findByRole("textbox", { name: "Saved prompt" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: "Automation prompt" }),
    ).toBeNull();
  });

  it("uses the standard editor to complete an automation with a missing prompt", () => {
    const onUpdate = vi.fn(async (_update: AgentExecutionUpdate) => {});
    render(
      <AutomationDetailView
        automation={{
          ...REUSE_ENVIRONMENT_AUTOMATION,
          execution: { ...REUSE_ENVIRONMENT_EXECUTION, prompt: "" },
        }}
        projectLabel="Test project"
        runsState={NO_RUNS}
        actionPending={false}
        editing
        onUpdateAgent={onUpdate}
        onToggle={() => {}}
        onEdit={() => {}}
        onRunNow={() => {}}
        onDelete={() => {}}
        onOpenThread={() => {}}
      />,
    );

    expect(
      (screen.getByRole("button", { name: "Edit prompt" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Run now" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const save = screen.getByRole("button", { name: "Save Prompt" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Automation prompt"), {
      target: { value: "Review the failed build" },
    });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);

    expect(onUpdate).toHaveBeenCalledWith({
      prompt: "Review the failed build",
      providerId: "codex",
      model: "gpt-5.6-codex",
      reasoningLevel: "medium",
      serviceTier: null,
      permissionMode: "accept-edits",
    });
  });

  it("routes both pickers to a reused environment and re-keys permissions on a provider change", () => {
    const onUpdate = vi.fn(async (_update: AgentExecutionUpdate) => {});
    render(
      <AutomationDetailView
        automation={REUSE_ENVIRONMENT_AUTOMATION}
        projectLabel="Test project"
        runsState={NO_RUNS}
        actionPending={false}
        editing
        onUpdateAgent={onUpdate}
        onToggle={() => {}}
        onEdit={() => {}}
        onRunNow={() => {}}
        onDelete={() => {}}
        onOpenThread={() => {}}
      />,
    );

    const picker = screen.getByTestId("bb-provider-model-picker");
    expect(picker.getAttribute("data-routing-kind")).toBe("environment");
    expect(picker.getAttribute("data-routing-id")).toBe("env_test");
    expect(picker.getAttribute("data-provider-change-allowed")).toBe("true");
    fireEvent.click(picker);
    const permission = screen.getByLabelText("Permission mode");
    expect(permission.getAttribute("data-provider-id")).toBe("claude");
    expect(permission.getAttribute("data-routing-kind")).toBe("environment");
    fireEvent.click(permission);
    fireEvent.click(screen.getByText("Save Prompt"));

    expect(onUpdate).toHaveBeenCalledWith({
      prompt: "Summarize the inbox",
      providerId: "claude",
      model: "claude-sonnet-5",
      reasoningLevel: "high",
      serviceTier: "fast",
      permissionMode: "full",
    });
  });

  it("shows the stored script with capped overflow and no environment values", () => {
    const storedScript = Array.from(
      { length: 20 },
      (_, index) => `echo "report ${index + 1}"`,
    ).join("\n");
    const { container } = render(
      <AutomationDetailView
        automation={{
          ...AUTOMATION,
          execution: {
            mode: "script",
            workingDirectory: { type: "project" },
            resolvedWorkingDirectory: "/srv/projects/digest",
            script: storedScript,
            interpreter: "bash",
            timeoutMs: 60_000,
            env: {
              REPORT_OUTPUT: "/private/reports",
              GH_TOKEN: "secret-token",
            },
          },
        }}
        projectLabel="Personal"
        runsState={{
          runs: [],
          nextCursor: null,
          loading: false,
          loadingMore: false,
          error: null,
          loadMore: () => {},
          retry: () => {},
        }}
        actionPending={false}
        onToggle={() => {}}
        onEdit={() => {}}
        onRunNow={() => {}}
        onDelete={() => {}}
        onOpenThread={() => {}}
      />,
    );

    expect(screen.getByRole("heading", { name: "Script" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Script file" })).toBeNull();
    expect(container.textContent).toContain("2 env vars");
    expect(container.textContent).toContain("/srv/projects/digest");
    expect(container.textContent).not.toContain("Project source");
    expect(container.textContent).not.toContain("/private/reports");
    expect(container.textContent).not.toContain("secret-token");

    const scriptScroll = screen.getByRole("region", {
      name: "Script contents",
    });
    expect(scriptScroll.querySelector("pre")?.textContent).toContain(
      storedScript,
    );
    expect(scriptScroll.className).toContain("max-h-64");
    expect(scriptScroll.className).toContain("transient-scrollbar");
    expect(scriptScroll.hasAttribute("data-scrollbar-scrolling")).toBe(false);
    Object.defineProperties(scriptScroll, {
      clientHeight: { configurable: true, value: 160 },
      scrollHeight: { configurable: true, value: 320 },
      scrollTop: { configurable: true, value: 0, writable: true },
    });
    fireEvent.scroll(scriptScroll);
    expect(scriptScroll.dataset.scrollbarScrolling).toBe("true");
    expect(
      container.querySelector('[data-automation-script-fade="below"]'),
    ).not.toBeNull();

    scriptScroll.scrollTop = 160;
    fireEvent.scroll(scriptScroll);
    expect(
      container.querySelector('[data-automation-script-fade="below"]'),
    ).toBeNull();
  });
});
