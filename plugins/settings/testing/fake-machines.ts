import { vi } from "vitest";
import {
  defaultExperiments,
  graduatedExperiments,
  type Host,
} from "@bb/domain";
import type {
  ServerMoveStatusResponse,
  SystemMachineProvider,
} from "@bb/server-contract";
import {
  Hosts,
  People,
  Projects,
  Providers,
  ServerMove,
  System,
  Threads,
} from "@get-bb/plugin";
import { Sharing } from "@get-bb/plugin/bb-only";
import { fakeInApp } from "@get-bb/plugin/testing/app";
import { always, testConfig } from "./render-section";

export const machineApi = {
  update: vi.fn(),
  delete: vi.fn(),
  suspend: vi.fn(),
  retryCleanup: vi.fn(),
  deleteOldCopy: vi.fn(),
  moveStatus: vi.fn(),
  checkMove: vi.fn(),
  startMove: vi.fn(),
  listThreads: vi.fn(),
  countThreads: vi.fn(),
  shared: vi.fn(),
  providerCli: vi.fn(),
};

const NO_MOVE: ServerMoveStatusResponse = { move: null, lastMove: null };

export function resetMachineApi() {
  for (const call of Object.values(machineApi)) call.mockReset();
  machineApi.moveStatus.mockResolvedValue(NO_MOVE);
  machineApi.listThreads.mockResolvedValue([]);
  machineApi.countThreads.mockResolvedValue({ total: 0 });
  machineApi.providerCli.mockResolvedValue({});
}

export function fakeMachines({
  hosts,
  projects = [],
  machineProviders = [],
  providers = [],
  primaryHostId = "host_primary",
  isMember = false,
}: {
  hosts: () => readonly Host[];
  projects?: readonly object[];
  machineProviders?: readonly SystemMachineProvider[];
  providers?: readonly object[];
  primaryHostId?: string | null;
  isMember?: boolean;
}) {
  const config = always({
    ...testConfig,
    primaryHostId,
    primaryHostPlatform: primaryHostId === null ? null : "darwin",
    experiments: {
      ...defaultExperiments,
      ...graduatedExperiments,
      serverMove: true,
      sharing: isMember,
    },
  });
  const known = always(hosts());
  const allProjects = always(projects);
  return [
    fakeInApp(System, { observe: () => config as never }),
    fakeInApp(Hosts, {
      observe: () => known as never,
      list: async () => [...hosts()],
      listProviders: async () => [...machineProviders],
      update: machineApi.update,
      delete: machineApi.delete,
      suspend: machineApi.suspend,
      retryCleanup: machineApi.retryCleanup,
      providerCli: { status: machineApi.providerCli } as never,
    }),
    fakeInApp(Projects, { observe: () => allProjects as never }),
    fakeInApp(Providers, { list: (async () => providers) as never }),
    fakeInApp(ServerMove, {
      moveStatus: machineApi.moveStatus,
      checkMove: machineApi.checkMove,
      startMove: machineApi.startMove,
      deleteOldCopy: machineApi.deleteOldCopy,
    }),
    fakeInApp(Threads, {
      list: machineApi.listThreads,
      count: machineApi.countThreads,
    }),
    fakeInApp(People, {
      me: (async () => ({ id: "usr_sam", isOwner: !isMember })) as never,
    }),
    fakeInApp(Sharing, { shared: machineApi.shared }),
  ];
}
