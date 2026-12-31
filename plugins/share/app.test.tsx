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
import { experimental_makeActionContext } from "@get-bb/plugin/bb-only/testing";
import { fakeService, makePanelController } from "@get-bb/plugin/testing";
import { Share, type ChatPage } from "./contract";
import { closeShare, openQuestions, openShare } from "./dialog";
import type { Access, Me, Person, SharingClient } from "./people";
import { describeChange } from "./ui/AccessLog";
import { describeHere, nameHere } from "./ui/WhoIsHere";

const app = await loadPluginApp(() => import("./app"));
const overlay = app.appOverlays[0]!;
const page = app.settingsSections[0]!;
const viewerNotice = app.composerCustomizations[0]!.banners![0]!;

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
    viewerNotice,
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

function showRoom({
  viewer = false,
  room = { messages: [], hasMore: false },
  send = vi.fn(
    async (_input: { threadId: string; text: string }) =>
      ({ ok: true, progress: "complete" }) as const,
  ),
}: {
  viewer?: boolean;
  room?: ChatPage;
  send?: (input: {
    threadId: string;
    text: string;
  }) => Promise<{ ok: true; progress: "complete" }>;
} = {}) {
  const tab = app.tabs.find(
    (
      item,
    ): item is Extract<
      typeof item,
      { context: { kind: "thread" }; availability: "fixed" }
    > =>
      item.context.kind === "thread" &&
      item.availability === "fixed" &&
      item.id === "chat",
  )!;
  const people = sharing({
    access: async () => ({ ...thread, role: viewer ? "viewer" : "editor" }),
  });
  const slot = renderSlot(
    tab,
    { threadId: "thr_1", environment: null },
    {
      appContext: app,
      experiments: ["sharing"],
      services: [
        fakeService(Share, {
          room: () => room,
          image: () => ({ mime: "image/png", content: "YWJj" }) as const,
          earlier: ({ before }) => ({
            messages: [
              {
                id: before - 1,
                text: "Yesterday’s message",
                authorId: sam.id,
                sentAt: 1,
              },
            ],
            hasMore: false,
          }),
          sendMessage: (input) => send(input),
        }),
      ],
      sdk: { experimental_people: people as never },
    },
  );
  return { slot, send };
}

it("toggles the fixed Chat tab from the header only when sharing with people", async () => {
  const panel = makePanelController({ toggleTab: vi.fn(() => true) });
  const action = app.threadActions.find((item) => item.id === "chat")!;
  const item = (data: boolean, isHidden = false) =>
    action.item({
      ...experimental_makeActionContext({ panel }),
      data,
      thread: {
        id: "thr_1",
        projectId: "proj_1",
        parentThreadId: null,
        parentNotifications: "auto",
        archivedAt: null,
        pinnedAt: null,
        sectionId: null,
        isUnread: false,
        isHidden,
        status: "idle",
        environment: null,
      },
    });
  expect(item(false)).toBeNull();
  expect(item(true, true)).toBeNull();
  await item(true)?.run({ requestRename: vi.fn() });
  expect(panel.toggleTab).toHaveBeenCalledWith({
    tab: { id: "chat", availability: "fixed", context: { kind: "thread" } },
  });
  expect(app.tabs).toContainEqual(
    expect.objectContaining({
      id: "chat",
      availability: "fixed",
      context: { kind: "thread" },
    }),
  );
  expect(app.threadActions).toContainEqual(
    expect.objectContaining({ id: "chat", placement: "header", title: "Chat" }),
  );
  expect(app.threadActions.some((item) => item.id === "write-to-people")).toBe(
    false,
  );
});

it("sends to the room on Enter, not on Shift+Enter", async () => {
  const { send } = showRoom();
  const input = await screen.findByLabelText("Chat message");
  expect(screen.getByText(/Messages never go to the agent/)).toBeTruthy();
  fireEvent.change(input, { target: { value: "  Hey everyone!  " } });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith({
      threadId: "thr_1",
      text: "Hey everyone!",
    }),
  );
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(""));
});

it("groups nearby messages, loads older ones and keeps viewers read-only", async () => {
  const now = Date.now();
  showRoom({
    viewer: true,
    room: {
      messages: [
        { id: 3, authorId: sam.id, text: "Hello", sentAt: now - 2000 },
        {
          id: 4,
          authorId: sam.id,
          text: "What do you think?",
          sentAt: now - 1000,
        },
        { id: 5, authorId: olivia.id, text: "Looks great!", sentAt: now },
      ],
      hasMore: true,
    },
  });
  const log = await screen.findByRole("log");
  await within(log).findByText("Sam");
  expect(within(log).getAllByText("Sam")).toHaveLength(1);
  const avatar = within(log).getByText("S");
  const row = avatar.parentElement!.parentElement!;
  expect(row.classList.contains("items-end")).toBe(true);
  expect(within(row).getByText("What do you think?")).toBeTruthy();
  expect(within(row).queryByText("Hello")).toBeNull();
  expect(screen.queryByLabelText("Chat message")).toBeNull();
  expect(screen.getByText(/read-only access/)).toBeTruthy();
  fireEvent.click(screen.getByText("Earlier messages"));
  await within(log).findByText("Yesterday’s message");
  expect(within(log).getByText("Hello")).toBeTruthy();
});

it("keeps the draft on failure", async () => {
  showRoom({
    send: async () => {
      throw new Error("Offline");
    },
  });
  const input = await screen.findByLabelText("Chat message");
  fireEvent.change(input, { target: { value: "Please retry" } });
  fireEvent.click(screen.getByLabelText("Send message"));
  await screen.findByText(/Offline/);
  expect((input as HTMLTextAreaElement).value).toBe("Please retry");
  fireEvent.change(input, { target: { value: "" } });
});

it("previews selected and pasted images, removes one and sends the other without text", async () => {
  const createObjectURL = vi.fn(() => "blob:test");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    },
  );
  try {
    const { send } = showRoom();
    const input = await screen.findByLabelText("Chat message");
    const image = new File(["abc"], "one.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Choose images"), {
      target: { files: [image] },
    });
    expect(screen.getByAltText("one.png")).toBeTruthy();
    fireEvent.paste(input, {
      clipboardData: {
        files: [new File(["def"], "two.png", { type: "image/png" })],
      },
    });
    fireEvent.click(screen.getByLabelText("Remove one.png"));
    expect(screen.queryByAltText("one.png")).toBeNull();
    fireEvent.click(screen.getByLabelText("Send message"));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        threadId: "thr_1",
        text: "",
        images: [{ name: "two.png", content: "ZGVm" }],
      }),
    );
    await waitFor(() => expect(screen.queryByAltText("two.png")).toBeNull());
    expect(revokeObjectURL).toHaveBeenCalledTimes(
      createObjectURL.mock.calls.length,
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it("opens an attached image for a viewer without offering an upload", async () => {
  showRoom({
    viewer: true,
    room: {
      hasMore: false,
      messages: [
        {
          id: 4,
          authorId: sam.id,
          text: "Screenshot",
          sentAt: 1,
          images: [{ id: 12, name: "preview.png", width: 500, height: 300 }],
        },
      ],
    },
  });
  const image = await screen.findByAltText("preview.png");
  expect(image.getAttribute("src")).toBe("data:image/png;base64,YWJj");
  fireEvent.click(screen.getByLabelText("Open preview.png"));
  expect(screen.getAllByAltText("preview.png")).toHaveLength(2);
  expect(screen.queryByLabelText("Attach images")).toBeNull();
});

it("rejects unsupported drops without losing the caption", async () => {
  const { send } = showRoom();
  const input = await screen.findByLabelText("Chat message");
  fireEvent.change(input, { target: { value: "Hello" } });
  fireEvent.drop(input, {
    dataTransfer: {
      files: [new File(["not a photo"], "file.txt", { type: "text/plain" })],
    },
  });
  expect(screen.getByRole("alert").textContent).toContain("PNG");
  expect((input as HTMLTextAreaElement).value).toBe("Hello");
  expect(send).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "" } });
});
