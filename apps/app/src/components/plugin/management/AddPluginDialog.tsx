import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@bb/shared-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb/shared-ui/dialog";
import { Icon } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";
import { applyPluginInstallJob } from "@/hooks/cache-owners/plugin-cache-owner";
import { startPluginInstall } from "@/hooks/queries/plugin-install-job-queries";
import { FullTrustWarning } from "./plugin-ui";

interface AddPluginDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AddPluginDialog({ open, onOpenChange }: AddPluginDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open ? <AddPluginDialogContent onOpenChange={onOpenChange} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AddPluginDialogContent({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [sourceText, setSourceText] = useState("");
  const source = sourceText.trim();
  const install = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (value: string) => startPluginInstall(fetch, value),
    onSuccess: (job) => {
      applyPluginInstallJob({ queryClient, job });
      onOpenChange(false);
    },
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add plugin</DialogTitle>
        <DialogDescription>
          Install from npm, a Git repository, or a local path.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div>
          <Input
            value={sourceText}
            autoFocus
            placeholder="https://github.com/owner/bb-plugin-name"
            aria-label="Plugin source"
            className="h-8 font-mono text-xs"
            onChange={(event) => setSourceText(event.target.value)}
          />
          <p className="mt-1.5 text-2xs text-subtle-foreground">
            GitHub repository URL · npm:package[@version] · ./local/path
          </p>
        </div>
        {install.isError ? (
          <p
            role="alert"
            className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-xs text-warning-text"
          >
            {pluginAdminErrorMessage(install.error)}
          </p>
        ) : null}

        <FullTrustWarning />
      </div>
      <DialogFooter className="gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => onOpenChange(false)}
        >
          Cancel
        </Button>
        <Button
          type="button"
          disabled={!source || install.isPending}
          aria-busy={install.isPending}
          onClick={() => install.mutate(source)}
        >
          {install.isPending ? (
            <Icon name="Spinner" className="animate-spin" />
          ) : null}
          Install plugin
        </Button>
      </DialogFooter>
    </>
  );
}
