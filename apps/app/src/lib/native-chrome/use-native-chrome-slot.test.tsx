// @vitest-environment jsdom

import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { settleLazyModules } from "@/test/lazy-modules";

vi.mock("@/lib/native-shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/native-shell")>()),
  shellSupportsGlassChrome: () => true,
}));

const { preloadNativeChrome, useNativeGlassChrome } =
  await import("./use-native-chrome-slot");

beforeAll(async () => {
  preloadNativeChrome();
  await settleLazyModules();
});

function glassAt(path: string): boolean {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <CompactViewportOverrideProvider isCompactViewport>
      <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
    </CompactViewportOverrideProvider>
  );
  return renderHook(() => useNativeGlassChrome(), { wrapper }).result.current;
}

describe("useNativeGlassChrome", () => {
  it.each([
    ["/projects/proj_1/threads/thr_1", true],
    ["/threads/thr_1", true],
    ["/threads/thr_1?panel=files", true],
    ["/", false],
    ["/settings", false],
    ["/projects/proj_1/threads/%74hr_1", false],
    ["/api/v1/file-previews/prv_1/index.html", false],
  ])("on %s is %s, as the shell classifies the document", (path, glass) => {
    expect(glassAt(path)).toBe(glass);
  });
});
