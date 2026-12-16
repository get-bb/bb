import { expect, expectTypeOf, it } from "vitest";
import * as v from "valibot";
import {
  state,
  slot,
  defineService,
  local,
  hook,
  event,
} from "../src/index.js";
import { definePlugin, Outlet, type Observation } from "../src/app.js";

const View = defineService(
  "tasks/view",
  {
    badge: slot<{ taskId: string }>(),
    button: slot<{ count: number }>(),
  },
  { on: "app" },
);
const Tasks = defineService("tasks", {
  get: state({ id: v.string(), output: v.string() }),
  changed: event(v.string()),
  before: hook({ input: v.string(), output: v.boolean() }),
  database: local<() => void>(),
});

it("infers injected slots without enabling remote locals or provider operations", () => {
  const consumer = definePlugin({
    inject: [Tasks, View],
    apply(ctx) {
      expectTypeOf(ctx.tasks.get("task_1")).toEqualTypeOf<
        Observation<string>
      >();
      expectTypeOf<
        Parameters<typeof ctx.on>[0]
      >().toEqualTypeOf<"tasks/changed">();
      ctx.tasksView.badge.add({
        id: "label",
        component: ({ taskId }) => taskId,
      });
      // @ts-expect-error Server-local access is unavailable.
      ctx.tasks.database();
      // @ts-expect-error Consumers cannot invalidate the owner's data.
      ctx.tasks.refresh("get");
      ctx.tasksView.badge.add({
        id: "label",
        // @ts-expect-error Contributions use the declared props.
        component: ({ count }: { count: number }) => count,
      });
      // @ts-expect-error Only slots can be rendered.
      Outlet({ of: Tasks, slot: "get", props: {} });
      // @ts-expect-error The badge takes a task ID, not an item count.
      Outlet({ of: View, slot: "badge", props: { count: 0 } });
    },
  });
  expect(consumer.services.inject[1].contract.members.badge.kind).toBe("slot");
  // @ts-expect-error An app cannot offer a server implementation.
  definePlugin({ provides: [Tasks], apply() {} });
});
