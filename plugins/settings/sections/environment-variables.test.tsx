// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Projects, System } from "@get-bb/plugin";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import type { MachineEnvironmentList } from "@bb/server-contract";
import { always, renderSection, testConfig } from "../testing/render-section";

const mocks = {
  list: vi.fn(),
  replace: vi.fn(),
  projectList: vi.fn(),
  projectReplace: vi.fn(),
  updateGeneral: vi.fn(),
};

function core() {
  const config = always(testConfig);
  const projects = always([
    { id: "proj_personal", name: "Personal", sources: [] },
    { id: "project-a", name: "Project A", sources: [] },
  ]);
  return [
    fakeInApp(System, {
      observe: () => config,
      settings: { updateGeneral: mocks.updateGeneral } as never,
      machineEnvironment: {
        list: mocks.list,
        replace: mocks.replace,
      } as never,
    }),
    fakeInApp(Projects, {
      observe: () => projects as never,
      machineEnvironment: {
        list: mocks.projectList,
        replace: mocks.projectReplace,
      } as never,
    }),
  ];
}

async function choose(scope: string) {
  fireEvent.pointerDown(screen.getByRole("button", { name: /^Scope/ }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: scope }));
}

async function showProject() {
  mocks.list.mockResolvedValue({
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    variables: [],
  });
  await renderSection("environment-variables", core());
  await screen.findByRole("button", { name: "Add variable" });
  await choose("Project A");
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("crypto", {
    getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    randomUUID: undefined,
  });
});

async function show(
  status: MachineEnvironmentList["builtInGit"]["status"] = "logged in",
) {
  mocks.list.mockResolvedValue({
    builtInGit: { status, statusMessage: "Git status" },
    variables: [{ name: "API_KEY", value: null, secret: true, note: null }],
  });
  await renderSection("environment-variables", core());
  await screen.findByDisplayValue("API_KEY");
}

it("stages additions and preserves an unchanged saved secret", async () => {
  await show();
  fireEvent.click(screen.getByRole("button", { name: "Add variable" }));
  fireEvent.change(screen.getByLabelText("Variable name 2"), {
    target: { value: "NEW_VALUE" },
  });
  fireEvent.change(screen.getByLabelText("Value for NEW_VALUE"), {
    target: { value: "example" },
  });
  expect(mocks.replace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save variables" }));
  await waitFor(() =>
    expect(mocks.replace).toHaveBeenCalledExactlyOnceWith({
      variables: [
        { name: "API_KEY", value: null, note: null },
        { name: "NEW_VALUE", value: "example", note: null },
      ],
    }),
  );
});

it("stages removal and lets users discard it without deleting", async () => {
  await show();
  fireEvent.click(screen.getByRole("button", { name: "Remove API_KEY" }));
  expect(screen.queryByDisplayValue("API_KEY")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(screen.getByDisplayValue("API_KEY")).toBeTruthy();
  expect(mocks.replace).not.toHaveBeenCalled();
});

it("retains a secret replacement when saving fails", async () => {
  await show();
  mocks.replace.mockRejectedValue(new Error("offline"));
  fireEvent.change(screen.getByLabelText("Value for API_KEY"), {
    target: { value: "replacement" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save variables" }));
  await screen.findByText(/Some changes could not be saved/);
  expect(screen.getByDisplayValue("replacement")).toBeTruthy();
});

it("saves an empty project override without copying inherited secrets and removes it to restore inheritance", async () => {
  const inherited = { name: "REGION", value: null, secret: true, note: null };
  const view = {
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    variables: [],
    inheritedVariables: [inherited],
  };
  mocks.projectList.mockResolvedValue(view);
  await showProject();
  fireEvent.click(
    await screen.findByRole("button", { name: "Override REGION" }),
  );
  expect(
    screen.queryByRole("switch", { name: "Automatic GH_TOKEN" }),
  ).toBeNull();
  mocks.projectList.mockResolvedValue({ ...view, variables: [inherited] });
  fireEvent.click(screen.getByRole("button", { name: "Save variables" }));
  await waitFor(() =>
    expect(mocks.projectReplace).toHaveBeenCalledWith("project-a", {
      variables: [{ name: "REGION", value: "", note: null }],
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByLabelText("Value for REGION").getAttribute("placeholder"),
    ).toContain("Saved secret"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove REGION" }));
  mocks.projectList.mockResolvedValue(view);
  fireEvent.click(screen.getByRole("button", { name: "Save variables" }));
  await waitFor(() =>
    expect(mocks.projectReplace).toHaveBeenLastCalledWith("project-a", {
      variables: [],
    }),
  );
  expect(mocks.replace).not.toHaveBeenCalled();
  expect(
    await screen.findByRole("button", { name: "Override REGION" }),
  ).toBeTruthy();
});

function variableNameOrder(): string[] {
  return [
    ...document.querySelectorAll<HTMLInputElement>(
      'input[aria-label^="Global variable "], input[aria-label^="Variable name "]',
    ),
  ].map((input) => input.value);
}

it("imports an inherited variable as one override and rejects partial malformed imports", async () => {
  mocks.projectList.mockResolvedValue({
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    variables: [],
    inheritedVariables: [
      { name: "REGION", value: null, secret: true, note: null },
    ],
  });
  await showProject();
  await screen.findByRole("button", { name: "Override REGION" });
  fireEvent.click(screen.getByRole("button", { name: "Import from .env" }));
  fireEvent.change(screen.getByLabelText("Environment file contents"), {
    target: { value: 'REGION=west\nBROKEN="unfinished' },
  });
  expect(
    screen.getByRole("button", { name: "Import" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Environment file contents"), {
    target: { value: "REGION=west" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Import" }));
  expect(variableNameOrder()).toEqual(["REGION"]);
  expect(screen.queryByRole("button", { name: "Override REGION" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save variables" }));
  await waitFor(() =>
    expect(mocks.projectReplace).toHaveBeenCalledWith("project-a", {
      variables: [{ name: "REGION", value: "west", note: null }],
    }),
  );
});

it("replaces an inherited row in place instead of appending the override", async () => {
  mocks.projectList.mockResolvedValue({
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    variables: [{ name: "ZULU", value: null, secret: true, note: null }],
    inheritedVariables: [
      { name: "ALPHA", value: null, secret: true, note: null },
      { name: "REGION", value: null, secret: true, note: null },
    ],
  });
  await showProject();
  await screen.findByRole("button", { name: "Override REGION" });
  expect(variableNameOrder()).toEqual(["ALPHA", "REGION", "ZULU"]);
  fireEvent.click(screen.getByRole("button", { name: "Override REGION" }));
  expect(variableNameOrder()).toEqual(["ALPHA", "REGION", "ZULU"]);
  expect(screen.getByRole("button", { name: "Remove REGION" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Override REGION" })).toBeNull();
});

it("lists the projects without the personal one, and links back to the global variables", async () => {
  mocks.projectList.mockResolvedValue({
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    variables: [],
    inheritedVariables: [
      { name: "REGION", value: null, secret: true, note: null },
    ],
  });
  await showProject();
  await screen.findByRole("button", { name: "Override REGION" });
  expect(
    screen
      .getAllByRole("link", { name: "global settings" })
      .map((link) => link.getAttribute("href")),
  ).toEqual([
    "/settings/environment-variables",
    "/settings/environment-variables",
  ]);
  fireEvent.pointerDown(screen.getByRole("button", { name: /^Scope/ }), {
    button: 0,
    ctrlKey: false,
  });
  expect(
    (await screen.findAllByRole("menuitem")).map((item) => item.textContent),
  ).toEqual(["All projects", "Project A"]);
});

it("turns the automatic token off at once and reads the list again", async () => {
  mocks.updateGeneral.mockResolvedValue({});
  await show();
  expect(mocks.list).toHaveBeenCalledOnce();
  const toggle = screen.getByRole("switch", { name: "Automatic GH_TOKEN" });
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(toggle.getAttribute("aria-checked")).toBe("false"),
  );
  expect(mocks.updateGeneral).toHaveBeenCalledWith(
    expect.objectContaining({ machineGitCredentialsEnabled: false }),
  );
  await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
});

it("reads the variables again when somebody else changes them", async () => {
  mocks.list.mockResolvedValue({
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    variables: [],
  });
  const slot = await renderSection("environment-variables", core());
  await screen.findByRole("button", { name: "Add variable" });
  mocks.list.mockResolvedValue({
    builtInGit: { status: "disabled", statusMessage: "Disabled" },
    variables: [{ name: "API_KEY", value: null, secret: true, note: null }],
  });
  await slot.tell("config-changed");
  expect(await screen.findByDisplayValue("API_KEY")).toBeTruthy();
});
