// One socket per workspace for the rows and the places (`shareFollow`): both hear it, it is
// closed when the last lets go, and an end of its own is told to each.
import type { WorkspaceEvent } from "@do-code/protocol";
import { describe, expect, it } from "vitest";
import type { FollowWorkspace } from "../../src/page/hub.ts";
import { shareFollow } from "../../src/page/sharedFollow.ts";
import type { Viewer } from "../../src/page/viewer.ts";

const viewer = (id: string) => ({ user: { id } }) as unknown as Viewer;

function sockets() {
  const opened: {
    workspaceId: string;
    handlers: { event(event: WorkspaceEvent): void; closed(): void };
    stopped: boolean;
  }[] = [];
  const follow: FollowWorkspace = async (_viewer, workspaceId, handlers) => {
    const socket = { workspaceId, handlers, stopped: false };
    opened.push(socket);
    return () => {
      socket.stopped = true;
    };
  };
  return { opened, follow };
}

const event = { type: "presence", here: [] } as unknown as WorkspaceEvent;

describe("shareFollow", () => {
  it("opens one socket for two that follow the same workspace, and closes it when both let go", async () => {
    const { opened, follow } = sockets();
    const shared = shareFollow(follow);
    const heard: string[] = [];
    const [a, b] = await Promise.all([
      shared(viewer("ada"), "w1", { event: () => heard.push("a"), closed() {} }),
      shared(viewer("ada"), "w1", { event: () => heard.push("b"), closed() {} }),
    ]);
    expect(opened).toHaveLength(1);
    opened[0]!.handlers.event(event);
    expect(heard).toEqual(["a", "b"]);
    a!();
    expect(opened[0]!.stopped).toBe(false);
    opened[0]!.handlers.event(event);
    expect(heard).toEqual(["a", "b", "b"]);
    b!();
    expect(opened[0]!.stopped).toBe(true);
  });

  it("keeps people and workspaces apart", async () => {
    const { opened, follow } = sockets();
    const shared = shareFollow(follow);
    const none = { event() {}, closed() {} };
    await shared(viewer("ada"), "w1", none);
    await shared(viewer("ada"), "w2", none);
    await shared(viewer("ben"), "w1", none);
    expect(opened.map((one) => one.workspaceId)).toEqual(["w1", "w2", "w1"]);
  });

  it("tells everyone of a socket that ended, and opens a new one for the next", async () => {
    const { opened, follow } = sockets();
    const shared = shareFollow(follow);
    const ended: string[] = [];
    await shared(viewer("ada"), "w1", { event() {}, closed: () => ended.push("a") });
    await shared(viewer("ada"), "w1", { event() {}, closed: () => ended.push("b") });
    opened[0]!.handlers.closed();
    expect(ended).toEqual(["a", "b"]);
    await shared(viewer("ada"), "w1", { event() {}, closed() {} });
    expect(opened).toHaveLength(2);
  });

  it("answers undefined to everyone when the socket could not be opened", async () => {
    const shared = shareFollow(async () => undefined);
    const none = { event() {}, closed() {} };
    expect(await shared(viewer("ada"), "w1", none)).toBeUndefined();
  });
});
