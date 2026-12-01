import { useMemo, useState } from "react";
import {
  UrlLink,
  experimental_parseMcpElicitation as parseMcpElicitation,
  experimental_validateMcpFormContent as validateMcpFormContent,
  useBbNavigate,
  type JsonValue,
  type McpElicitation,
  type McpElicitationResponse,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "./button";
import { Icon } from "./icon";
import {
  McpElicitationField,
  type McpFormDraftValue,
} from "./mcp-elicitation-field";

type McpElicitationSubmissionState =
  | { status: "ready" }
  | { status: "pending" }
  | { status: "failed"; message: string };

export interface McpElicitationSubmission {
  state: McpElicitationSubmissionState;
  busy: boolean;
  respond(response: JsonValue): Promise<void>;
  stopTurn(): Promise<void>;
  fail(message: string): void;
  reset(): void;
}

export function useMcpElicitationSubmission({
  submit,
  cancel,
}: Pick<
  PluginPendingInteractionProps,
  "submit" | "cancel"
>): McpElicitationSubmission {
  const [state, setState] = useState<McpElicitationSubmissionState>({
    status: "ready",
  });
  const busy = state.status === "pending";
  return {
    state,
    busy,
    async respond(response) {
      if (busy) return;
      setState({ status: "pending" });
      try {
        await submit(response);
      } catch {
        setState({
          status: "failed",
          message: "Could not send this response. Try again or stop the turn.",
        });
      }
    },
    async stopTurn() {
      if (busy) return;
      setState({ status: "pending" });
      try {
        await cancel();
      } catch {
        setState({
          status: "failed",
          message: "Could not stop this turn. Try again.",
        });
      }
    },
    fail(message) {
      setState({ status: "failed", message });
    },
    reset() {
      setState({ status: "ready" });
    },
  };
}

export function McpServerHeading({
  serverName,
  detail,
}: {
  serverName: string;
  detail: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-raised text-muted-foreground">
        <Icon name="Plug02" aria-hidden className="size-4" />
      </span>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">
          {serverName}
        </p>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}

export function McpElicitationStatus({
  submission,
  stoppable,
}: {
  submission: McpElicitationSubmission;
  stoppable: boolean;
}) {
  return (
    <>
      {submission.state.status === "failed" ? (
        <p className="text-sm text-destructive-text" role="alert">
          {submission.state.message}
        </p>
      ) : null}
      {submission.busy ? (
        <p className="text-xs text-muted-foreground" role="status">
          Sending response…
        </p>
      ) : null}
      {stoppable || submission.state.status === "failed" ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={submission.busy}
          onClick={() => void submission.stopTurn()}
        >
          Stop turn
        </Button>
      ) : null}
    </>
  );
}

function initialDrafts(
  elicitation: McpElicitation | null,
): Map<string, McpFormDraftValue> {
  if (elicitation?.kind !== "form") return new Map();
  return new Map(
    elicitation.fields.flatMap((field) =>
      field.defaultValue === null
        ? []
        : [
            [
              field.name,
              typeof field.defaultValue === "number"
                ? String(field.defaultValue)
                : field.defaultValue,
            ] as const,
          ],
    ),
  );
}

export function McpElicitationForm({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const navigate = useBbNavigate();
  const elicitation = useMemo(
    () => parseMcpElicitation(interaction.payload),
    [interaction.payload],
  );
  const submission = useMcpElicitationSubmission({ submit, cancel });
  const busy = submission.busy;
  const [drafts, setDrafts] = useState(() => initialDrafts(elicitation));
  const [formErrors, setFormErrors] = useState<{
    fields: Map<string, string>;
    formError: string | null;
  }>({ fields: new Map(), formError: null });
  const [urlOpened, setUrlOpened] = useState(false);

  const respond = (response: McpElicitationResponse) =>
    void submission.respond(response);

  const submitForm = () => {
    if (busy || elicitation?.kind !== "form") return;
    const content = Object.fromEntries(
      elicitation.fields.flatMap<[string, McpFormDraftValue | number]>(
        (field) => {
          const value = drafts.get(field.name);
          if (value === undefined) return [];
          if (field.kind === "number" || field.kind === "integer") {
            if (typeof value === "string" && value.trim() === "") return [];
            return [[field.name, Number(value)]];
          }
          return [[field.name, value]];
        },
      ),
    );
    const result = validateMcpFormContent(elicitation.fields, content);
    if (!result.success) {
      submission.reset();
      setFormErrors({
        fields: new Map(Object.entries(result.errors)),
        formError: result.formError,
      });
      return;
    }
    setFormErrors({ fields: new Map(), formError: null });
    respond({ action: "accept", content: result.data });
  };

  const openRequestedUrl = () => {
    if (busy || elicitation?.kind !== "url") return;
    if (!urlOpened) {
      const failure =
        "Could not open this link. Try again or decline the request.";
      try {
        if (!navigate.openUrl(elicitation.url)) {
          submission.fail(failure);
          return;
        }
      } catch {
        submission.fail(failure);
        return;
      }
      setUrlOpened(true);
    }
    respond({ action: "accept" });
  };

  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      aria-busy={busy}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submitForm();
      }}
    >
      {elicitation ? (
        <>
          <McpServerHeading
            serverName={elicitation.serverName}
            detail="MCP server"
          />
          {elicitation.message !== interaction.title ? (
            <p className="whitespace-pre-wrap break-words text-sm text-foreground">
              {elicitation.message}
            </p>
          ) : null}
          {elicitation.kind === "form" ? (
            <fieldset
              disabled={busy}
              aria-label="Form fields"
              className="min-w-0 space-y-4"
            >
              {elicitation.fields.map((field) => (
                <McpElicitationField
                  key={field.name}
                  field={field}
                  value={drafts.get(field.name)}
                  error={formErrors.fields.get(field.name)}
                  disabled={busy}
                  onChange={(value) => {
                    setDrafts((current) => {
                      const next = new Map(current);
                      if (value === undefined) next.delete(field.name);
                      else next.set(field.name, value);
                      return next;
                    });
                    setFormErrors((current) => {
                      const next = new Map(current.fields);
                      next.delete(field.name);
                      return { ...current, fields: next };
                    });
                  }}
                />
              ))}
              {formErrors.formError ? (
                <p role="alert" className="text-sm text-destructive-text">
                  {formErrors.formError}
                </p>
              ) : null}
            </fieldset>
          ) : elicitation.kind === "url" ? (
            <div className="space-y-2">
              <div className="flex min-w-0 items-start gap-2 rounded-md border border-border bg-surface-raised px-2.5 py-2">
                <Icon
                  name="Globe"
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <div className="min-w-0 text-xs">
                  <p className="break-all font-medium text-foreground">
                    {new URL(elicitation.url).host}
                  </p>
                  <p className="break-all text-muted-foreground">
                    {elicitation.url}
                  </p>
                </div>
              </div>
              {urlOpened && !busy ? (
                <UrlLink
                  href={elicitation.url}
                  className="text-sm text-primary underline"
                >
                  Open link again
                </UrlLink>
              ) : null}
            </div>
          ) : (
            <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
              {elicitation.reason}
            </p>
          )}
          <footer
            className={`flex flex-wrap items-center justify-between gap-2 ${elicitation.kind === "form" ? "sticky -bottom-3 z-10 -mx-3 -mb-3 border-t border-border-hairline bg-surface-recessed-solid px-3 pb-3 pt-2.5" : "mt-1"}`}
          >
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
              {elicitation.kind === "form" ? (
                <Button type="submit" size="sm" disabled={busy}>
                  {elicitation.fields.length === 0
                    ? "Accept"
                    : "Submit response"}
                </Button>
              ) : elicitation.kind === "url" ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={openRequestedUrl}
                >
                  {urlOpened
                    ? "Retry response"
                    : `Open ${new URL(elicitation.url).host}`}
                  <Icon name="ArrowUpRight" className="size-3" aria-hidden />
                </Button>
              ) : null}
            </div>
          </footer>
        </>
      ) : (
        <p className="text-sm text-muted-foreground" role="alert">
          This request could not be displayed.
        </p>
      )}
      <McpElicitationStatus
        submission={submission}
        stoppable={elicitation === null}
      />
    </form>
  );
}
