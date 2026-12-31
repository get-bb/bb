import { useMemo, useState } from "react";
import {
  Ui,
  ThreadsView,
  Composer,
  Interactions,
  Threads,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import type {
  JsonValue,
  PendingInteractionProps,
  PendingInteractionView,
} from "@get-bb/plugin/ui";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { QuestionForm } from "@/components/ui/question-form";
import {
  asyncQuestion,
  buildAsyncQuestionFormQuestions,
  type AsyncQuestionPayload,
  type AsyncQuestionResponse,
} from "./src/async-question-form.js";
import { computerUseIcon } from "./src/computer-use-icon.js";
import { CodexGoalBanner } from "./src/goal-card.js";
import {
  McpElicitationForm,
  McpElicitationStatus,
  McpServerHeading,
  useMcpElicitationSubmission,
} from "@/components/ui/mcp-elicitation-form";
import {
  codexMcpPermissionSchema,
  type CodexMcpPermission,
  type CodexMcpPermissionResponse,
} from "./src/mcp-elicitation-permission.js";

const mcpElicitation = {
  id: "mcp-elicitation",
  input: z.custom<JsonValue>(),
  output: z.custom<JsonValue>(),
};

function InvalidAsyncQuestion({
  cancel,
}: Pick<PendingInteractionProps, "cancel">) {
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
        Dismiss
      </Button>
    </div>
  );
}

function AsyncQuestionInteraction({
  interaction,
  submit,
  cancel,
}: Pick<PendingInteractionProps, "cancel"> & {
  interaction: Omit<PendingInteractionView, "payload"> & {
    payload: AsyncQuestionPayload;
  };
  submit(value: AsyncQuestionResponse): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <QuestionForm
      key={interaction.id}
      draftKey={`${interaction.threadId}:${interaction.id}`}
      questions={buildAsyncQuestionFormQuestions(interaction.payload.questions)}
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

function CodexMcpPermissionCard({
  interaction,
  permission,
  submit,
  cancel,
}: PendingInteractionProps & { permission: CodexMcpPermission }) {
  const submission = useMcpElicitationSubmission({ submit, cancel });
  const busy = submission.busy;
  const respond = (response: CodexMcpPermissionResponse) =>
    void submission.respond(response);

  return (
    <div className="flex min-w-0 flex-col gap-3" aria-busy={busy}>
      {permission.kind === "computer_use" &&
      (permission.riskLevel === "high" || permission.warning !== null) ? (
        <div
          className={`flex min-w-0 gap-2 rounded-md border px-2.5 py-2 text-xs ${permission.riskLevel === "high" ? "border-surface-destructive-border bg-surface-destructive text-destructive-text" : "border-border bg-surface-raised text-muted-foreground"}`}
        >
          <Icon
            name="AlertTriangle"
            aria-hidden
            className="mt-px size-3.5 shrink-0"
          />
          <div className="min-w-0 space-y-0.5">
            {permission.riskLevel === "high" ? (
              <p className="font-medium">High risk</p>
            ) : null}
            {permission.warning !== null ? (
              <p className="whitespace-pre-wrap break-words text-foreground">
                {permission.warning}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {permission.kind === "computer_use" ? (
        <div className="flex min-w-0 items-center gap-3">
          <span className="relative shrink-0">
            {permission.app.iconDataUrl ? (
              <img
                src={permission.app.iconDataUrl}
                alt=""
                className="size-9 object-contain"
              />
            ) : (
              <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface-raised text-muted-foreground">
                <Icon name="AppWindow" aria-hidden className="size-4" />
              </span>
            )}
            <img
              src={computerUseIcon}
              alt=""
              className="absolute -bottom-0.5 -right-0.5 size-4 rounded-[4px] ring-2 ring-surface-recessed"
            />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">
              {permission.app.name}
            </p>
            <p className="flex min-w-0 gap-1 text-xs text-muted-foreground">
              <span className="shrink-0">Computer Use</span>
              <span aria-hidden>·</span>
              <span className="truncate">{permission.app.id}</span>
            </p>
            <p className="truncate text-xs text-muted-foreground">
              Requested by MCP server{" "}
              <span className="font-mono">{permission.serverName}</span>
            </p>
          </div>
        </div>
      ) : (
        <>
          <McpServerHeading
            serverName={permission.serverName}
            detail="MCP server · tool call approval"
          />
          {permission.message !== interaction.title ? (
            <p className="whitespace-pre-wrap break-words text-sm text-foreground">
              {permission.message}
            </p>
          ) : null}
          <div className="min-w-0 space-y-2 rounded-md border border-border bg-surface-raised px-2.5 py-2 text-xs">
            {permission.toolName !== null ? (
              <p className="break-words font-mono font-medium text-foreground">
                {permission.toolName}
              </p>
            ) : null}
            {permission.toolDescription !== null ? (
              <p className="whitespace-pre-wrap break-words text-muted-foreground">
                {permission.toolDescription}
              </p>
            ) : null}
            {permission.params.length > 0 ? (
              <dl
                aria-label="Tool arguments"
                className="grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1"
              >
                {permission.params.map((param) => (
                  <div key={param.name} className="contents">
                    <dt className="truncate text-muted-foreground">
                      {param.label}
                    </dt>
                    <dd className="min-w-0 whitespace-pre-wrap break-all font-mono text-foreground">
                      {param.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-muted-foreground">No arguments</p>
            )}
            {permission.omittedParamCount > 0 ? (
              <p className="text-muted-foreground">
                {permission.omittedParamCount} more{" "}
                {permission.omittedParamCount === 1 ? "argument" : "arguments"}{" "}
                not shown
              </p>
            ) : null}
          </div>
        </>
      )}
      <footer className="mt-1 flex flex-wrap items-center justify-between gap-2">
        {permission.scopes.includes("always") ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => respond({ action: "accept", persist: "always" })}
          >
            Always allow
          </Button>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => respond({ action: "decline" })}
          >
            Decline
          </Button>
          {permission.kind === "computer_use" ? (
            permission.scopes.includes("session") ? (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() =>
                  respond({ action: "accept", persist: "session" })
                }
              >
                Allow for this session
              </Button>
            ) : null
          ) : (
            <>
              {permission.scopes.includes("session") ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    respond({ action: "accept", persist: "session" })
                  }
                >
                  Allow for this session
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => respond({ action: "accept" })}
              >
                Allow
              </Button>
            </>
          )}
        </div>
      </footer>
      <McpElicitationStatus submission={submission} stoppable={false} />
    </div>
  );
}

function CodexMcpElicitation(props: PendingInteractionProps) {
  const permission = useMemo(
    () => codexMcpPermissionSchema.safeParse(props.interaction.payload),
    [props.interaction.payload],
  );
  return permission.success ? (
    <CodexMcpPermissionCard {...props} permission={permission.data} />
  ) : (
    <McpElicitationForm {...props} />
  );
}

export default definePlugin({
  inject: [Ui, ThreadsView, Composer, Interactions, Threads],
  apply(ctx) {
    ctx.interactions.render(asyncQuestion, {
      component: AsyncQuestionInteraction,
      invalid: InvalidAsyncQuestion,
    });
    ctx.interactions.render(mcpElicitation, {
      component: CodexMcpElicitation,
    });
    ctx.composer.customization.add({
      id: "goal",
      scopes: ["thread"],
      banners: [{ id: "goal", chrome: "bare", component: CodexGoalBanner }],
    });
  },
});
