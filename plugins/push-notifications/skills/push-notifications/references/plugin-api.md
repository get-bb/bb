# Notifications from a plugin

Send one from server code:

```ts
const { channels } = await bb.sdk.plugins.callRpc({
  pluginId: "push-notifications",
  method: "notifications.send",
  input: { title: "Deploy failed", body: "api-prod rolled back", threadId },
  outputSchema: z.object({
    ok: z.literal(true),
    channels: z.array(z.enum(["web", "desktop", "mobile"])),
  }),
});
```

`body` and `threadId` are optional. Empty `channels` means nothing was
delivered. `web` and `desktop` are listed when those channels are on, and
`mobile` when Expo accepted at least one device.

Other methods:

- `notifications.test` takes `{ channel }`.
- `threadNotifications.list` takes `{ threadIds }`, up to 200.
- `threadNotifications.set` takes `{ threadId, level }`.

`bb plugin rpc inspect push-notifications notifications.send` prints the
schemas. The SDK's plugin settings API changes the same settings as
`bb plugin config`.
