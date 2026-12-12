# Pilot comparison

Compared with SDK 0.6.309, against the same transports. These are source
changes to the preview, not a migration of every first-party entry.

| Pilot                                   | Previously                                                                               | Now                                                                                                       | Deliberately unchanged                                                |
| --------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Git status                              | Three resource listener methods, separate producer registration and Context invalidation | Three typed on calls, one state source containing read and watch, scoped publication refresh              | Existing status RPC, query key aliases and legacy reads               |
| GitHub PR Status                        | Disconnected watcher and read, global Context control                                    | Watch alongside viewer-aware read; publication refreshes affected keys                                    | Existing store, polling and permissions                               |
| Keep Awake                              | Stream descriptor wrapped with ctx.observe, extra client model factory                   | Configuration method returns its app store; defineService also names the local settings model             | Optimistic edits, write serialization, host reconciliation            |
| Concurrency Limit and Storage Retention | Separate host listener convention                                                        | Same on convention as other lifecycle events                                                              | One reconnect listener per worker, early cancellation                 |
| Push Notifications                      | Two channel declarations; realtime token injected on both entries                        | One service event map; owner emits; app subscribes via the declared namespace                             | Original event names, receipts, permission checks and delivery policy |
| Opt-in todo starter                     | Every write manually invalidates the read; hook accepts a remote method                  | One cell initialized from storage. Each successful write sets its value. Hook accepts an observable only. | Stable default scaffold and original RPC method names                 |

The aim isn't line count. External state still has to explain when it
changes. Git still explicitly requests refresh, and event-only plugins
declare an owner and a namespace. The reduction is in independent
registrations and author decisions: no separate watch registration, no
client read wrapper and no cache protocol in the starter. No plugin has
to implement a second wire or rediscover its own remote event name.

A runnable contrast is the generated todo plugin versus Git. The former
owns its writes; the latter must reconcile external changes. Do not make
the todo plugin implement Git's invalidation strategy.
