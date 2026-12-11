import { useMemo, useState } from "react";
import {
  experimental_Icon as Icon,
  useBbNavigate,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { openConnectionTools } from "./settings.js";
import { toolChangeCardPayloadSchema } from "./tool-change-card.js";

export function ToolChangeCard({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const parsed = useMemo(
    () => toolChangeCardPayloadSchema.safeParse(interaction.payload),
    [interaction.payload],
  );
  const navigate = useBbNavigate();
  const [busy, setBusy] = useState(false);
  const payload = parsed.success ? parsed.data : null;

  if (payload === null) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">This notice is invalid.</p>
        <Button
          variant="outline"
          onClick={() => void cancel().catch(() => undefined)}
        >
          Dismiss
        </Button>
      </div>
    );
  }

  const answer = (action: "review" | "dismiss"): void => {
    setBusy(true);
    if (action === "review") {
      openConnectionTools(payload.connectionId);
      navigate.experimental_toSettings();
    }
    void submit({ action })
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  const count = payload.tools.length + payload.more;
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <Icon
          name="AlertTriangle"
          className="mt-0.5 size-4 shrink-0 text-warning"
          aria-hidden
        />
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium text-foreground">
            {payload.name} changed its tools
          </p>
          <p className="text-sm text-muted-foreground">
            The agent tried to use{" "}
            <span className="font-mono text-foreground">{payload.called}</span>.{" "}
            {payload.name} added or changed{" "}
            {count === 1 ? "this tool" : `${count} tools`} since they were last
            approved, so bb hides {count === 1 ? "it" : "them"} from agents
            until you review the change in Settings.
          </p>
        </div>
      </div>
      <ul aria-label="Changed tools" className="space-y-0.5 pl-6 text-sm">
        {payload.tools.map((entry) => (
          <li key={entry.tool} className="flex gap-2">
            <span className="min-w-0 truncate font-mono text-foreground">
              {entry.tool}
            </span>
            <span className="text-muted-foreground">
              {entry.kind === "new" ? "new" : "changed"}
            </span>
          </li>
        ))}
        {payload.more === 0 ? null : (
          <li className="text-muted-foreground">and {payload.more} more</li>
        )}
      </ul>
      <div className="flex gap-2 pl-6">
        <Button disabled={busy} onClick={() => answer("review")}>
          Review in Settings
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => answer("dismiss")}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
