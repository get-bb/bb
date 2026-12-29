import { expect, it } from "vitest";
import { loadPluginApp } from "@get-bb/plugin/bb-only/testing/app";

it("keeps the ids that people saved, and the places of its parts", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const place = ({
    id,
    group,
    order,
  }: {
    id: string;
    group: string;
    order?: number;
  }) => [id, group, order].join(" ");

  expect(app.tabs.map(({ id }) => id)).toEqual(["info"]);
  expect(app.threadRailOutlines.map(({ id }) => id)).toEqual(["outline"]);
  expect(app.messageMetadata.map(({ id }) => id)).toEqual(["time"]);
  expect(app.threadActions.map(place)).toMatchInlineSnapshot(`
    [
      "split 1_open 10",
      "newThreadInEnvironment 1_open 30",
      "copyLink 1_open 20",
      "read 1_state 30",
      "pin 1_state 20",
      "parentNotifications 1_state 60",
      "rename 2_organize 10",
      "regenerateTitle 2_organize 20",
      "archive 4_lifecycle ",
      "delete 4_lifecycle ",
    ]
  `);
  expect(app.messageActions.map(({ id }) => id)).toMatchInlineSnapshot(`
    [
      "copyLink",
      "copy",
      "edit",
      "addToChat",
      "addSelectionToChat",
      "fork",
    ]
  `);
  expect(app.threadInfoRows.map(place)).toMatchInlineSnapshot(`
    [
      "parent 1_thread 10",
      "parentNotifications 1_thread 20",
      "project 1_thread 30",
      "environment 2_environment 10",
      "machine 2_environment 15",
      "environmentProvisioningFailure 2_environment 20",
      "directory 2_environment 30",
      "archived 5_lifecycle 10",
    ]
  `);
  expect(app.threadInfoSections.map(place)).toMatchInlineSnapshot(`
    [
      "childThreads 1_related 10",
      "forks 1_related 20",
      "threadStorage 3_storage 10",
    ]
  `);
  expect(
    app.threadContextItems.map((item) => [
      place(item),
      item.banner !== null,
      item.card?.kind ?? null,
    ]),
  ).toMatchInlineSnapshot(`
    [
      [
        "parent-thread 1_thread 10",
        true,
        "row",
      ],
      [
        "childThreads 1_related 10",
        false,
        "section",
      ],
    ]
  `);
});
