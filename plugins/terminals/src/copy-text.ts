import { copyToClipboard } from "@get-bb/plugin/experimental-ui";
import { toast } from "sonner";

export async function copyText(
  text: string,
  successMessage: string,
  errorMessage: string,
): Promise<void> {
  if (await copyToClipboard({ text })) toast.success(successMessage);
  else toast.error(errorMessage);
}
