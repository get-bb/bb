import { Device } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { useCallback } from "react";
import { toast } from "sonner";

export function useCopyText() {
  const device = useService(Device);
  return useCallback(
    async (text: string, successMessage: string, errorMessage: string) => {
      if (await device.copyToClipboard({ text })) toast.success(successMessage);
      else toast.error(errorMessage);
    },
    [device],
  );
}
