import { defineApi, query, s, workspaceItems, serve } from "@bb-box/app-kit";
const api = defineApi({
  name: "test.bb.items",
  permissions: { read: { title: "List owner items", grantedTo: "owner" } },
  operations: {
    list: query({
      permission: "read",
      input: s.object({}),
      output: workspaceItems,
    }),
  },
});
serve(api, {
  list: (_, who) => ({
    items: [
      {
        label: who.name,
        detail: `${who.via} via ${who.app}`,
        path: "/",
        updatedAt: 0,
      },
    ],
  }),
});
