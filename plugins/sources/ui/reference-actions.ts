import { z } from "zod";
import {
  experimental_REFERENCE_ACTION_GROUPS,
  type ExperimentalReference,
  type ExperimentalReferenceActionItemInput,
  type ExperimentalReferenceActionRegistration,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { SOURCES_PLUGIN_ID, threadSourceSchema } from "../contract";
import { sourceTitle } from "../titles";
import { requestAdd } from "./add-requests";

const addResultSchema = z.object({ source: threadSourceSchema });

function referenceTarget(reference: ExperimentalReference): string {
  return reference.kind === "url" ? reference.url : reference.path;
}

async function addReference(
  { sdk, threadId, reference, label }: ExperimentalReferenceActionItemInput,
  pinned: boolean,
): Promise<void> {
  const target = referenceTarget(reference);
  try {
    await requestAdd(
      {
        threadId,
        target,
        title: sourceTitle(
          label,
          reference.kind === "url" ? "link" : "file",
          target,
        ),
        hostId: reference.kind === "file" ? reference.hostId : null,
        pinned,
      },
      async (input) =>
        (
          await sdk.plugins.callRpc({
            pluginId: SOURCES_PLUGIN_ID,
            method: "add",
            input,
            outputSchema: addResultSchema,
          })
        ).source,
    );
    toast.success(pinned ? "Pinned in Sources" : "Added to Sources");
  } catch (error) {
    toast.error(
      error instanceof Error ? error.message : "Could not add it to Sources",
    );
  }
}

export const SOURCES_REFERENCE_ACTIONS: readonly ExperimentalReferenceActionRegistration[] =
  [
    {
      id: "addToSources",
      title: "Add to Sources",
      icon: "Plus",
      group: experimental_REFERENCE_ACTION_GROUPS.save,
      order: 10,
      item: (input) => ({
        label: "Add to Sources",
        run: () => addReference(input, false),
      }),
    },
    {
      id: "pinInSources",
      title: "Pin in Sources",
      icon: "Pin",
      group: experimental_REFERENCE_ACTION_GROUPS.save,
      order: 20,
      item: (input) => ({
        label: "Pin in Sources",
        run: () => addReference(input, true),
      }),
    },
  ];
