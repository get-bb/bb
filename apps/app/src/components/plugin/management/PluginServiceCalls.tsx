import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { jsonValueSchema } from "@bb/domain";
import { Input } from "@bb/shared-ui/input";
import { Button } from "@bb/shared-ui/button";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";
import {
  callPluginService,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";

type Offer = NonNullable<
  NonNullable<PluginListItem["context"]>["offers"]
>[number];
type Operation = NonNullable<Offer["calls"]>[number];

function OperationForm({
  providerId,
  contractId,
  call,
}: {
  providerId: string;
  contractId: string;
  call: Operation;
}) {
  const [id, setId] = useState("");
  const [input, setInput] = useState("");
  const result = useMutation({
    meta: { showErrorToast: false },
    retry: false,
    mutationFn: () =>
      callPluginService(fetch, {
        providerId,
        contractId,
        member: call.name,
        ...(call.id ? { id } : {}),
        ...(call.input
          ? { input: jsonValueSchema.parse(JSON.parse(input)) }
          : {}),
      }),
  });
  const label = contractId + " / " + call.name;
  return (
    <details className="border-border rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer">
        {label} <span className="text-muted-foreground">· {providerId}</span>
      </summary>
      <form
        className="mt-3 flex flex-col items-start gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!result.isPending) result.mutate();
        }}
      >
        {call.id ? (
          <Input
            aria-label="Resource ID"
            placeholder="Resource ID"
            value={id}
            disabled={result.isPending}
            required
            onChange={(event) => {
              result.reset();
              setId(event.target.value);
            }}
          />
        ) : null}
        {call.input ? (
          <Input
            aria-label="JSON input"
            placeholder="JSON input"
            value={input}
            disabled={result.isPending}
            required
            onChange={(event) => {
              result.reset();
              setInput(event.target.value);
            }}
          />
        ) : null}
        <Button type="submit" size="sm" disabled={result.isPending}>
          {call.kind === "state" ? "Read" : "Run"} {call.name}
        </Button>
        {result.isError ? (
          <p role="alert" className="text-destructive">
            {pluginAdminErrorMessage(result.error)}
          </p>
        ) : null}
        {result.isSuccess ? (
          <pre className="bg-muted max-h-48 w-full overflow-auto rounded-md p-2 text-xs">
            {JSON.stringify(result.data, null, 2)}
          </pre>
        ) : null}
      </form>
    </details>
  );
}

export function PluginServiceCalls({
  plugins,
}: {
  plugins: readonly PluginListItem[];
}) {
  const forms = plugins
    .filter((plugin) => plugin.enabled)
    .flatMap((plugin) =>
      (plugin.context?.offers ?? [])
        .filter((offer) => offer.selected)
        .flatMap((offer) =>
          (offer.calls ?? []).map((call) => (
            <OperationForm
              key={JSON.stringify([
                plugin.id,
                offer.id,
                offer.version,
                call.name,
              ])}
              providerId={plugin.id}
              contractId={offer.id}
              call={call}
            />
          )),
        ),
    );
  if (!forms.length) return null;
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-sm font-medium">
        Service operations
      </summary>
      <p className="text-muted-foreground text-sm">
        Runs as you. A method can change data. Check the selected plugin before
        running it.
      </p>
      {forms}
    </details>
  );
}
