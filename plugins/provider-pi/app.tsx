import { useMemo, useState, type FormEvent } from "react";
import {
  definePluginApp,
  experimental_useThreadExtensionState,
  useComposer,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { QuestionForm } from "@/components/ui/question-form";
import {
  PI_EXTENSION_STATUS_KIND_NAME,
  PI_EXTENSION_UI_RENDERER_ID,
  piExtensionStatusStateSchema,
  piExtensionUiPayloadDataSchema,
  type PiExtensionUiPayloadData,
} from "./src/extension-ui-contract.js";

function parseRequest(payload: unknown): PiExtensionUiPayloadData | null {
  if (typeof payload !== "object" || payload === null) return null;
  const direct = piExtensionUiPayloadDataSchema.safeParse(payload);
  if (direct.success) return direct.data;
  const data = (payload as { data?: unknown }).data;
  const wrapped = piExtensionUiPayloadDataSchema.safeParse(data);
  return wrapped.success ? wrapped.data : null;
}

function ExtensionUiInteraction({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const request = useMemo(
    () => parseRequest(interaction.payload),
    [interaction.payload],
  );
  const [text, setText] = useState(request?.prefill ?? "");
  const [busy, setBusy] = useState(false);

  if (!request) {
    return (
      <div className="space-y-3 text-xs text-muted-foreground">
        <p>This request could not be displayed.</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void cancel()}
        >
          Cancel
        </Button>
      </div>
    );
  }

  const send = async (value: unknown) => {
    setBusy(true);
    try {
      await submit(value as never);
    } catch (cause) {
      setBusy(false);
      throw cause;
    }
  };

  const dismiss = async () => {
    setBusy(true);
    try {
      await cancel();
    } catch {
      setBusy(false);
    }
  };

  const finish = (value: unknown) => {
    if (busy) return;
    void send(value).catch(() => {});
  };

  if (request.method === "select") {
    const options = request.options ?? [];
    return (
      <QuestionForm
        key={interaction.id}
        questions={[
          {
            id: request.requestId,
            prompt: request.fullTitle ?? request.message ?? "",
            shortLabel: "Select",
            multiSelect: false,
            allowFreeText: false,
            required: true,
            options: options.map((label, index) => ({
              value: `option-${index}`,
              label,
            })),
          },
        ]}
        disabled={busy}
        cancelDisabled={busy}
        onCancel={cancel}
        onSubmit={async (answers) => {
          const selected = answers[request.requestId]?.selected[0];
          const index = selected?.startsWith("option-")
            ? Number(selected.slice("option-".length))
            : Number.NaN;
          const option = options[index];
          if (option === undefined)
            throw new Error(`Unknown option: ${selected}`);
          await send(option);
        }}
      />
    );
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (request.method === "confirm") return;
    finish(text);
  };

  return (
    <form
      onSubmit={onSubmit}
      className="flex flex-col gap-3 text-xs text-muted-foreground"
    >
      {request.fullTitle ? (
        <p className="text-sm text-foreground">{request.fullTitle}</p>
      ) : null}
      {request.message ? (
        <p className="text-sm text-foreground">{request.message}</p>
      ) : null}
      {request.method === "input" ? (
        <input
          type="text"
          className="w-full rounded-md border border-border bg-surface-raised px-3 py-2 text-sm text-foreground focus-visible:border-ring/50 focus-visible:outline-none"
          value={text}
          placeholder={request.placeholder}
          autoFocus
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
      ) : null}
      {request.method === "editor" ? (
        <textarea
          className="min-h-32 w-full resize-y rounded-md border border-border bg-surface-raised px-3 py-2 font-mono text-sm text-foreground focus-visible:border-ring/50 focus-visible:outline-none"
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
        />
      ) : null}
      {request.method === "confirm" ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => finish(false)}
          >
            No
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => finish(true)}
          >
            Yes
          </Button>
        </div>
      ) : null}
      {request.method !== "confirm" ? (
        <div className="flex items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void dismiss()}
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={busy}>
            Submit
          </Button>
        </div>
      ) : null}
    </form>
  );
}

function ExtensionStatusLine({ threadId }: { threadId: string }) {
  const state = piExtensionStatusStateSchema.safeParse(
    experimental_useThreadExtensionState(
      threadId,
      PI_EXTENSION_STATUS_KIND_NAME,
    ),
  );
  if (!state.success || state.data.statuses.length === 0) return null;
  const line = state.data.statuses.map((status) => status.text).join(" · ");
  return (
    <output
      aria-label="Pi extension status"
      title={line}
      className="block truncate px-3 py-1.5 text-xs text-muted-foreground"
    >
      {line}
    </output>
  );
}

function ExtensionStatusBanner() {
  const { scope } = useComposer();
  return scope.kind === "thread" ? (
    <ExtensionStatusLine threadId={scope.threadId} />
  ) : null;
}

export default definePluginApp((app) => {
  app.slots.pendingInteraction({
    id: PI_EXTENSION_UI_RENDERER_ID,
    component: ExtensionUiInteraction,
  });
  app.composer.customize({
    id: "extension-status",
    scopes: ["thread"],
    banners: [{ id: "extension-status", component: ExtensionStatusBanner }],
  });
});
