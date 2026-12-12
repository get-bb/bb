import { describe, expect, it, vi } from "vitest";
import type { AppFileExternalOpenIntent } from "@/lib/app-navigation-host";
import { buildOpenFileExternallyHandler } from "./threadWorkspaceOpenPath";

describe("buildOpenFileExternallyHandler", () => {
  it.each([true, false])(
    "offers the preview fallback only when the preview confirmed a file (%s)",
    (confirmedFile) => {
      const openFileExternally = vi.fn(
        (_intent: AppFileExternalOpenIntent) => true,
      );
      const openFilePreview = vi.fn(() => true);
      const open = buildOpenFileExternallyHandler({
        canOpenFileExternally: true,
        lineNumber: 7,
        openFileExternally,
        openFilePreview,
        root: { kind: "workspace", environmentId: "env_1" },
      });

      open?.("notes.md", confirmedFile);

      const intent = openFileExternally.mock.calls[0]?.[0];
      expect(intent).toEqual({
        target: { kind: "workspace", environmentId: "env_1", path: "notes.md" },
        location: { kind: "line", line: 7, column: null },
        ...(confirmedFile ? { openFilePreview } : {}),
      });
      expect(intent?.openFilePreview).toBe(
        confirmedFile ? openFilePreview : undefined,
      );
    },
  );
});
