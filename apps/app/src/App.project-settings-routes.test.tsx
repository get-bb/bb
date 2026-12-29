// @vitest-environment jsdom

import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { whenCriticalLoadsSettled } from "./lib/split-prefetch";
import {
  MemoryRouter,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { AppRoutes } from "./App";

vi.mock("./components/layout/AppLayout", () => ({
  AppLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("./views/SettingsDetailView", () => ({
  SettingsDetailView: ({ param }: { param: string }) => {
    const id = useParams()[param];
    return <h1>Project detail: {id}</h1>;
  },
}));
vi.mock("./views/SettingsView", () => ({
  SettingsView: () => <h1>Settings</h1>,
}));

function NavigationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output>
        {location.pathname}
        {location.search}
        {location.hash}
      </output>
      <button onClick={() => void navigate(-1)}>Back</button>
    </>
  );
}

function renderRoute(path: string) {
  render(
    <MemoryRouter initialEntries={["/settings", path]} initialIndex={1}>
      <NavigationProbe />
      <AppRoutes />
    </MemoryRouter>,
  );
}

afterAll(() => whenCriticalLoadsSettled());
afterEach(cleanup);

it.each(["/settings", "/settings/appearance"])(
  "shows a busy status until settings loads at %s",
  async (path) => {
    renderRoute(path);
    expect(
      screen.getByRole("status", { name: "Loading", busy: true }),
    ).toBeTruthy();

    expect(
      await screen.findByRole("heading", { name: "Settings" }),
    ).toBeTruthy();
    expect(screen.queryByRole("status", { name: "Loading" })).toBeNull();
  },
);

describe("project settings routes", () => {
  it.each([
    "proj_example",
    "proj_missing",
    "proj_personal",
    "project with spaces",
  ])("opens the existing detail for legacy project %s", async (projectId) => {
    renderRoute(
      `/projects/${encodeURIComponent(projectId)}/settings?from=bookmark#checkouts`,
    );
    expect(
      await screen.findByRole("heading", {
        name: `Project detail: ${projectId}`,
      }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(
      `/settings/projects/${encodeURIComponent(projectId)}?from=bookmark#checkouts`,
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      await screen.findByRole("heading", { name: "Settings" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("/settings");
  });
});
