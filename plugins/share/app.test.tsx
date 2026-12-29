// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import { closeShare, openQuestions, openShare } from "./dialog";
import { closeNote, toggleNote } from "./notes";
import type { Access, Me, Person, SharingClient } from "./people";
import { describeChange } from "./ui/AccessLog";
import { describeHere, nameHere } from "./ui/WhoIsHere";

const app = await loadPluginApp(() => import("./app"));
const overlay = app.appOverlays[0]!;
const page = app.settingsSections[0]!;
const noteBox = app.composerCustomizations[0]!.banners![0]!;

const person = (id: string, name: string, isOwner = false): Person => ({
  id,
  name,
  isOwner,
  removedAt: null,
});
const olivia = person("usr_olivia", "Olivia Stone", true);
const sam = person("usr_sam", "Sam");
const priya = person("usr_priya", "Priya");

const owner: Me = {
  person: olivia,
  role: "admin",
  several: true,
  sharing: "on",
  mayInvite: true,
};
const thread: Access = {
  place: { level: "thread", id: "thr_1", title: "Fix the login" },
  role: "admin",
  private: false,
  mayBePrivate: true,
  people: [
    { personId: olivia.id, role: "admin", from: "owner" },
    { personId: sam.id, role: "editor", from: "here" },
  ],
  invites: [],
  threadCount: 3,
  machines: [{ id: "host_1", name: "Mac mini" }],
  threadMachines: { chosen: [], always: [], suggested: [], available: [] },
};
const bee = { id: "host_bee", name: "bee" };
const omarchy = { id: "host_omarchy", name: "omarchy" };

function sharing(over: Partial<Record<keyof SharingClient, unknown>> = {}) {
  return {
    me: vi.fn(async () => owner),
    list: vi.fn(async () => ({ people: [olivia, sam, priya] })),
    access: vi.fn(async () => thread),
    presence: vi.fn(async () => ({
      people: [
        { personId: olivia.id, threadIds: ["thr_1"] },
        { personId: sam.id, threadIds: ["thr_1"] },
      ],
    })),
    listInvites: vi.fn(async () => ({ invites: [] })),
    shared: vi.fn(async () => ({
      machines: [
        {
          id: "host_1",
          name: "Mac mini",
          ownerId: null,
          shared: true,
          maxPermissionMode: null,
          mayChange: true,
        },
      ],
      plugins: [{ id: "github", name: "GitHub", audience: "owner" }],
    })),
    log: vi.fn(async () => ({ entries: [], nextBefore: null })),
    setRole: vi.fn(async () => thread),
    setPrivate: vi.fn(async () => thread),
    setMachines: vi.fn(async () => thread),
    shareMachine: vi.fn(async () => ({ ok: true, progress: "complete" })),
    setPluginAudience: vi.fn(async () => ({ ok: true, progress: "complete" })),
    writeNote: vi.fn(async () => ({ ok: true, progress: "complete" })),
    createInvite: vi.fn(async () => ({
      invite: {
        id: "inv_1",
        place: thread.place,
        role: "viewer",
        note: "Kim",
        maxUses: 1,
        uses: 0,
        createdBy: olivia.id,
        createdAt: 1,
        expiresAt: Date.now() + 86_400_000,
      },
      token: "secret",
      path: "/join#secret",
    })),
    ...over,
  };
}

function show(
  registration: Parameters<typeof renderSlot>[0],
  people: ReturnType<typeof sharing>,
  experiments = ["sharing"],
) {
  return renderSlot(
    registration,
    {},
    {
      appContext: app,
      experiments,
      composer: {
        scope: {
          kind: "thread",
          threadId: "thr_1",
          projectId: "proj_1",
          environmentId: null,
        },
      },
      sdk: {
        experimental_people: people as never,
        system: {
          config: async () => ({ serverUrl: "http://192.168.1.5:3000" }),
        } as never,
        projects: {
          list: async () => [
            { id: "proj_personal", name: "Personal" },
            { id: "proj_1", name: "Rockets" },
          ],
        } as never,
      },
    },
  );
}

const choose = async (button: HTMLElement, item: RegExp) => {
  fireEvent.keyDown(button, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
};

afterEach(() => {
  act(closeShare);
  act(() => closeNote("thr_1"));
  cleanup();
});

it("shares a thread with someone who is here, and changes what they can do", async () => {
  const people = sharing();
  show(overlay, people);
  act(() => openShare({ threadId: "thr_1" }));
  const dialog = await screen.findByRole("dialog", {
    name: "Share Fix the login",
  });
  const list = await within(dialog).findByRole("list", {
    name: "People with access to this thread",
  });
  expect(within(list).getByText("Owner")).toBeTruthy();
  expect(
    within(list).queryByRole("button", { name: "Role of Olivia Stone" }),
  ).toBeNull();
  expect(dialog.textContent).toContain("counts for the 2 threads under it");
  expect(dialog.textContent).toContain("Sam can run any command on Mac mini");

  await choose(
    within(list).getByRole("button", { name: "Role of Sam" }),
    /^Viewer/u,
  );
  await waitFor(() =>
    expect(people.setRole).toHaveBeenLastCalledWith({
      threadId: "thr_1",
      personId: sam.id,
      role: "viewer",
    }),
  );
  await waitFor(() =>
    expect(
      (
        within(list).getByRole("button", {
          name: "Role of Sam",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  await choose(
    within(list).getByRole("button", { name: "Role of Sam" }),
    /^Remove from this thread/u,
  );
  await waitFor(() =>
    expect(people.setRole).toHaveBeenLastCalledWith({
      threadId: "thr_1",
      personId: sam.id,
      role: null,
    }),
  );
  await choose(
    within(dialog).getByRole("button", { name: /Add someone who is here/u }),
    /Priya/u,
  );
  await waitFor(() =>
    expect(people.setRole).toHaveBeenLastCalledWith({
      threadId: "thr_1",
      personId: priya.id,
      role: "editor",
    }),
  );
});

it("makes an invite link on an address that others can open", async () => {
  const people = sharing();
  show(overlay, people);
  act(() => openShare({ projectId: "proj_1" }));
  fireEvent.change(await screen.findByLabelText("Who the invite is for"), {
    target: { value: " Kim " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create link" }));
  const link = await screen.findByLabelText("Invite link");
  await waitFor(() =>
    expect((link as HTMLInputElement).value).toBe(
      "http://192.168.1.5:3000/join#secret",
    ),
  );
  expect(people.createInvite).toHaveBeenCalledWith({
    projectId: "proj_1",
    role: "editor",
    note: "Kim",
  });
});

it("says who can run commands on which machines, and changes them for everyone", async () => {
  const people = sharing({
    access: vi.fn(async () => ({
      ...thread,
      machines: [],
      people: [
        ...thread.people,
        { personId: priya.id, role: "viewer", from: "here" },
      ],
      threadMachines: {
        chosen: [bee],
        always: [],
        suggested: [],
        available: [bee, omarchy],
      },
    })),
  });
  show(overlay, people);
  act(() => openShare({ threadId: "thr_1" }));
  const machines = await screen.findByRole("region", {
    name: "Machines everyone here can use",
  });
  expect(machines.textContent).toContain(
    "Sam can run any command on bee, through the agents here. Viewers can't.",
  );
  fireEvent.change(screen.getByLabelText("Who the invite is for"), {
    target: { value: "Kim" },
  });
  expect(machines.textContent).toContain("Sam and Kim can run any command");

  await choose(
    within(machines).getByRole("button", { name: "Add machine" }),
    /omarchy/u,
  );
  await waitFor(() =>
    expect(people.setMachines).toHaveBeenLastCalledWith({
      threadId: "thr_1",
      hostIds: [bee.id, omarchy.id],
    }),
  );
  const remove = within(machines).getByRole("button", { name: "Remove bee" });
  await waitFor(() =>
    expect((remove as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(remove);
  await waitFor(() =>
    expect(people.setMachines).toHaveBeenLastCalledWith({
      threadId: "thr_1",
      hostIds: [],
    }),
  );
});

it("keeps the machines a thread has used when the first person is invited", async () => {
  const calls: string[] = [];
  const { createInvite } = sharing();
  const people = sharing({
    setMachines: vi.fn(async () => {
      calls.push("setMachines");
      return thread;
    }),
    createInvite: vi.fn(async () => {
      calls.push("createInvite");
      return (createInvite as () => Promise<unknown>)();
    }),
    access: vi.fn(async () => ({
      ...thread,
      machines: [],
      people: [thread.people[0]],
      threadMachines: {
        chosen: [],
        always: [],
        suggested: [bee],
        available: [bee, omarchy],
      },
    })),
  });
  show(overlay, people);
  act(() => openShare({ threadId: "thr_1" }));
  const button = await screen.findByRole("button", { name: "Create link" });
  expect(people.setMachines).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByLabelText("Invite link");
  expect(people.setMachines).toHaveBeenCalledWith({
    threadId: "thr_1",
    hostIds: [bee.id],
  });
  expect(calls).toEqual(["setMachines", "createInvite"]);
});

it("says when a shared thread has no machines", async () => {
  show(
    overlay,
    sharing({ access: vi.fn(async () => ({ ...thread, machines: [] })) }),
  );
  act(() => openShare({ threadId: "thr_1" }));
  expect(
    await screen.findByText(
      "None, so the agents here can't run commands while Sam can write.",
    ),
  ).toBeTruthy();
});

it("shows no controls to someone who is not an Admin of the place", async () => {
  show(
    overlay,
    sharing({
      me: async () => ({ ...owner, person: sam, mayInvite: false, role: null }),
      access: async () => ({ ...thread, role: "editor" }),
    }),
  );
  act(() => openShare({ threadId: "thr_1" }));
  await screen.findByText("Sam");
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: /Role of/u })).toBeNull();
  expect(screen.queryByLabelText("Who the invite is for")).toBeNull();
});

it("asks for nothing while the experiment is off", async () => {
  const people = sharing();
  show(overlay, people, []);
  act(() => openShare({ threadId: "thr_1" }));
  await act(async () => {});
  expect(screen.queryByRole("dialog")).toBeNull();
  for (const call of Object.values(people)) expect(call).not.toHaveBeenCalled();
});

it("puts everything the owner can share on one page", async () => {
  const people = sharing();
  show(page, people);
  const list = await screen.findByRole("list", {
    name: "Everyone who uses this bb",
  });
  await within(list).findByRole("button", { name: "Role of Priya" });
  expect(
    within(list).getByRole("button", { name: "Role of Priya" }).textContent,
  ).toBe("Only what is shared");
  expect(
    await screen.findByRole("button", { name: "Share Rockets" }),
  ).toBeTruthy();
  expect(screen.queryByText("Personal")).toBeNull();
  fireEvent.click(
    await screen.findByRole("switch", { name: "Share Mac mini" }),
  );
  await waitFor(() =>
    expect(people.shareMachine).toHaveBeenCalledWith({
      hostId: "host_1",
      shared: false,
    }),
  );
  const limit = screen.getByRole("button", {
    name: "Limit for other people on Mac mini",
  });
  await waitFor(() =>
    expect((limit as HTMLButtonElement).disabled).toBe(false),
  );
  await choose(limit, /Accept Edits at most/);
  await waitFor(() =>
    expect(people.shareMachine).toHaveBeenLastCalledWith({
      hostId: "host_1",
      maxPermissionMode: "accept-edits",
    }),
  );
  expect(document.body.textContent).toContain("Other people can use 0 of 1.");
  fireEvent.click(screen.getByRole("button", { name: "Show plugins" }));
  const github = screen.getByRole("switch", {
    name: "Let other people use GitHub",
  });
  await waitFor(() =>
    expect((github as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(github);
  await waitFor(() =>
    expect(people.setPluginAudience).toHaveBeenCalledWith({
      pluginId: "github",
      audience: "everyone",
    }),
  );
});

it("writes to the people in a thread from its own box", async () => {
  const people = sharing();
  const slot = show(noteBox, people);
  expect(slot.container.textContent).toBe("");
  act(() => toggleNote("thr_1"));
  const input = screen.getByLabelText("Write to the people in this thread");
  fireEvent.change(input, { target: { value: "Is this ok?" } });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(people.writeNote).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(people.writeNote).toHaveBeenCalledWith({
      threadId: "thr_1",
      text: "Is this ok?",
    }),
  );
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(""));
  fireEvent.keyDown(input, { key: "Escape" });
  expect(slot.container.textContent).toBe("");
  expect(people.access).not.toHaveBeenCalled();
});

it("lists what agents wait for, yours first", async () => {
  const question = (id: string, title: string, who: Person) => ({
    id,
    threadId: `thr_${id}`,
    threadTitle: title,
    projectId: "proj_1",
    askedAt: 1,
    personId: who.id,
  });
  show(
    overlay,
    sharing({
      questions: async () => ({
        questions: [
          question("1", "Fix the login", sam),
          question("2", "Write the docs", olivia),
        ],
      }),
    }),
  );
  act(openQuestions);
  await screen.findByText("Asks you");
  expect(
    screen.getAllByRole("listitem").map(({ textContent }) => textContent),
  ).toEqual(["Write the docsAsks you", "Fix the loginAsks Sam"]);
});

it("tells someone who may only read a thread, and locks the composer", async () => {
  const slot = show(
    noteBox,
    sharing({
      me: async () => ({ ...owner, person: sam, role: null }),
      access: async () => ({ ...thread, role: "viewer" }),
    }),
  );
  await screen.findByText(/You can read this thread, but not write in it/);
  expect(slot.inspection.composer.inputLocked).toBe(true);
});

it("asks for sign-in before anybody can be invited", async () => {
  show(
    page,
    sharing({ me: async () => ({ ...owner, sharing: "needs-sign-in" }) }),
  );
  await screen.findByRole("button", { name: "Open Devices" });
  expect(screen.queryByLabelText("Who the invite is for")).toBeNull();
});

it("says who is here and what changed in plain words", () => {
  expect(describeHere([sam])).toBe("Sam is here");
  expect(describeHere([sam, priya])).toBe("Sam and Priya are here");
  expect(describeHere([sam, priya, olivia])).toBe("Sam and 2 others are here");
  expect(nameHere([olivia])).toBe("Olivia");
  expect(nameHere([sam, priya])).toBe("Sam, Priya");
  expect(nameHere([sam, priya, olivia])).toBe("Sam, Priya +1");
  expect(
    describeChange({
      id: 1,
      at: 1,
      action: "role-given",
      actor: olivia,
      subject: sam,
      place: { level: "project", id: "proj_1", title: "Rockets" },
      role: "viewer",
      detail: null,
    }),
  ).toBe("Olivia Stone made Sam Viewer of Rockets");
});
