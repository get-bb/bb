import type { Client, Shell, ThreadsView } from "@get-bb/plugin";
import {
  THREAD_INFO_ROW_GROUPS as ROW_GROUPS,
  THREAD_INFO_SECTION_GROUPS as SECTION_GROUPS,
  lazy,
  ThreadInfo,
  type ThreadTabProps,
} from "@get-bb/plugin/ui";

const loadEntries = () => import("./entries.js");

const ParentRow = lazy(() =>
  loadEntries().then((module) => ({ default: module.default.ParentRow })),
);
const ParentNotificationsRow = lazy(() =>
  loadEntries().then((module) => ({
    default: module.default.ParentNotificationsRow,
  })),
);
const ProjectRow = lazy(() =>
  loadEntries().then((module) => ({ default: module.default.ProjectRow })),
);
const EnvironmentRow = lazy(() =>
  loadEntries().then((module) => ({ default: module.default.EnvironmentRow })),
);
const MachineRow = lazy(() =>
  loadEntries().then((module) => ({ default: module.default.MachineRow })),
);
const EnvironmentProvisioningFailureRow = lazy(() =>
  loadEntries().then((module) => ({
    default: module.default.EnvironmentProvisioningFailureRow,
  })),
);
const DirectoryRow = lazy(() =>
  loadEntries().then((module) => ({ default: module.default.DirectoryRow })),
);
const ArchivedRow = lazy(() =>
  loadEntries().then((module) => ({ default: module.default.ArchivedRow })),
);
const ChildThreadsSection = lazy(() =>
  loadEntries().then((module) => ({
    default: module.default.ChildThreadsSection,
  })),
);
const ForksSection = lazy(() =>
  loadEntries().then((module) => ({ default: module.default.ForksSection })),
);
const ThreadStorageSection = lazy(() =>
  loadEntries().then((module) => ({
    default: module.default.ThreadStorageSection,
  })),
);

function InfoTab(props: ThreadTabProps) {
  return <ThreadInfo {...props} />;
}

export function addThreadInfo(
  shell: Client<typeof Shell, "app">,
  threadsView: Client<typeof ThreadsView, "app">,
): void {
  shell.tab.add({
    context: { kind: "thread" },
    availability: "fixed",
    id: "info",
    title: "Info",
    tooltip: "Thread info",
    icon: "Info",
    layout: "flush",
    component: InfoTab,
  });
  threadsView.infoRow.add({
    id: "parent",
    group: ROW_GROUPS.thread,
    order: 10,
    component: ParentRow,
  });
  threadsView.infoRow.add({
    id: "parentNotifications",
    group: ROW_GROUPS.thread,
    order: 20,
    component: ParentNotificationsRow,
  });
  threadsView.infoRow.add({
    id: "project",
    group: ROW_GROUPS.thread,
    order: 30,
    component: ProjectRow,
  });
  threadsView.infoRow.add({
    id: "environment",
    group: ROW_GROUPS.environment,
    order: 10,
    component: EnvironmentRow,
  });
  threadsView.infoRow.add({
    id: "machine",
    group: ROW_GROUPS.environment,
    order: 15,
    component: MachineRow,
  });
  threadsView.infoRow.add({
    id: "environmentProvisioningFailure",
    group: ROW_GROUPS.environment,
    order: 20,
    component: EnvironmentProvisioningFailureRow,
  });
  threadsView.infoRow.add({
    id: "directory",
    group: ROW_GROUPS.environment,
    order: 30,
    component: DirectoryRow,
  });
  threadsView.infoRow.add({
    id: "archived",
    group: ROW_GROUPS.lifecycle,
    order: 10,
    component: ArchivedRow,
  });
  threadsView.infoSection.add({
    id: "childThreads",
    group: SECTION_GROUPS.related,
    order: 10,
    component: ChildThreadsSection,
  });
  threadsView.infoSection.add({
    id: "forks",
    group: SECTION_GROUPS.related,
    order: 20,
    component: ForksSection,
  });
  threadsView.infoSection.add({
    id: "threadStorage",
    group: SECTION_GROUPS.storage,
    order: 10,
    component: ThreadStorageSection,
  });
}
