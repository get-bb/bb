// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { AccessGate } from "./AccessGate";

const preview = {
  place: { level: "project", id: "proj_1", title: "Rockets" },
  role: "editor",
  invitedBy: "Olivia",
  expiresAt: 2_000_000_000_000,
  signedInAs: null as object | null,
  accountName: null as string | null,
};

function open(
  answers: Record<string, () => Response>,
  address = "/join#secret-token",
) {
  const bodies: Record<string, unknown> = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request =
        input instanceof Request
          ? input
          : new Request(new URL(String(input), "http://bb.test"), init);
      const path = new URL(request.url).pathname.replace("/api/v1/people", "");
      bodies[path] = await request.json();
      return answers[path]!();
    }),
  );
  window.history.replaceState(null, "", address);
  const { wrapper } = createQueryClientTestHarness();
  render(<AccessGate>app content</AccessGate>, { wrapper });
  return bodies;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("asks someone new for a name, and takes the token out of the address", async () => {
  const bodies = open({
    "/join/preview": () => Response.json(preview),
    "/join": () =>
      Response.json(
        { code: "invite_invalid", message: "This invite was already used" },
        { status: 410 },
      ),
  });
  await screen.findByRole("heading", {
    name: "Olivia invites you to the project Rockets",
  });
  expect(window.location.href).not.toContain("secret-token");
  const join = screen.getByRole("button", { name: "Join" });
  expect((join as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Your name/u), {
    target: { value: " Sam " },
  });
  fireEvent.click(join);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "already used",
  );
  expect(bodies["/join"]).toMatchObject({ token: "secret-token", name: "Sam" });
});

it("goes on after signing in to a bb account, with the name from there", async () => {
  window.sessionStorage.setItem("bb.join-invite", "kept-token");
  const bodies = open(
    {
      "/join/preview": () =>
        Response.json({ ...preview, accountName: "Sam Lee" }),
    },
    "/join",
  );
  const name = await screen.findByLabelText(/Your name/u);
  expect((name as HTMLInputElement).value).toBe("Sam Lee");
  expect(bodies["/join/preview"]).toMatchObject({ token: "kept-token" });
  expect(window.sessionStorage.getItem("bb.join-invite")).toBeNull();
});

it("asks no name of someone who is signed in, and says why a link fails", async () => {
  open({
    "/join/preview": () =>
      Response.json({
        ...preview,
        signedInAs: {
          id: "usr_1",
          name: "Sam",
          isOwner: false,
          removedAt: null,
        },
      }),
  });
  await screen.findByText("You are signed in as Sam.");
  expect(screen.queryByLabelText(/Your name/u)).toBeNull();
  cleanup();

  open({
    "/join/preview": () =>
      Response.json(
        { code: "invite_invalid", message: "This invite has ended" },
        { status: 410 },
      ),
  });
  await screen.findByRole("heading", { name: "This invite can't be used" });
  expect(screen.getByRole("alert").textContent).toContain("has ended");
});
