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
  expect(app.messageMetadata.map(({ id }) => id)).toEqual(["time"]);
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
