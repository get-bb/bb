# Framework reduction: what bb actually needs

Decision record for the opt-in plugin SDK. Baseline: bb `df1a1679a1` (0.6.309).
This is a framework inventory, not a second count of product endpoints. See the
[SDK parity report](../plugin-sdk-parity.md) for product coverage.

## Reference implementations

I compared [DeepSeek Harness 741a7ae](https://github.com/deepseek-ai/deepseek-harness/tree/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90)
and its [vendor manifest](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/vendor/README.md).
That tree includes changes to upstream Cordis 4.0.0-rc.12; it isn't evidence
that installing the npm package gives us every Harness feature.

| bb responsibility today                                                                  | Reference implementation in that tree                                                                           | Decision                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Three entry builders, injection aliases, explicit legacy capability                      | vendor/cordis/src/context.ts, registry.ts, reflect.ts                                                           | One composition model. Keep distinct entry lifetimes and deny undeclared capabilities at runtime.                                                                              |
| Service registry, provide/get, waiting for dependencies, reactivation                    | vendor/cordis/src/registry.ts and reflect.ts                                                                    | Compare reuse with native. Preserve owner check, cycle diagnostics, staged activation and last-known-good rollback.                                                            |
| Effects, cleanup, cancellation                                                           | vendor/cordis/src/fiber.ts                                                                                      | One owner per registration. Caller cancellation cannot cancel a whole worker.                                                                                                  |
| Local thread events, six resource changes, connection state                              | vendor/cordis/src/events.ts                                                                                     | Route through one typed on API. Resource IDs and shorter signals remain source filters. Don't subscribe to an unfiltered firehose.                                             |
| Remote connect, discover, host and namespaces                                            | docs/api-gateway.md                                                                                             | Keep ordinary methods and explicit endpoints. No ambient lookup or implicit object hydration. Discovery of unknown implementors is different from declaring a known namespace. |
| Channel declaration, publish and on                                                      | packages/api/remotes/src/remote-events.ts                                                                       | Forward explicitly declared events using the existing signal wire. Not all local events are public. Never infer authorization from event names.                                |
| Client service tokens, provider registry, late arrival                                   | packages/api/job-controller/src/client/service.ts and vendor/cordis/src/service.ts                              | Same identity convention as server services. Local model, not a second wire contract. Preserve late installation and withdrawal.                                               |
| Reads, watch leases, invalidation, cache aliases                                         | packages/api/job-controller/src/client/service.ts (acquire/release), packages/api/job-controller/src/observe.ts | First/last demand belongs at the state source. Transport tags are compatibility details, not the client's state model.                                                         |
| React hooks, outlets, slot registration, navigation                                      | Harness client composition, not the Cordis kernel                                                               | Keep UI adapters separate. No React import in core. Keep slots injected.                                                                                                       |
| Jobs, background retries, storage, machines, threads, files, settings and other products | Product services, not the kernel                                                                                | Do not add framework methods. Keep explicit injection.                                                                                                                         |
| Test adapters, wire schemas, SDK graph and package floors                                | bb distribution and runtime responsibilities                                                                    | Test through the same binding as production. Preserve the stable ABI and earlier bundled helpers.                                                                              |

## Principal differences that a prototype must test

- bb stages a replacement while the prior provider is still live. A failed
  replacement must not withdraw a working service. A reference to a retired
  generation must not silently call the new owner.
- Server service calls cross a plugin ownership boundary even in process.
  Server methods are wrapped and asynchronous. App-local models can be plain
  objects. An app slot can outlive the synchronous registration callback.
- The same named dependency is not necessarily the same object in the
  daemon, server and app. Never put authority in a shared global Context.
- An RPC observation is not a framework event. A new subscriber needs the
  current value; a newly mounted listener must not hear old notifications.
  A lossless event history is different again: keep cursor-based reads.
- Product compatibility is not an argument for each old mechanism to
  survive on the preview surface. A migration adapter must say which wire
  behavior requires it and how we can tell when it has no users.

## Success criteria

Compare the same real consumer logic in two runtimes, measure rather than
guess at bundle cost, and name the unsupported cases. Then migrate real
producers and consumers. Check required/optional lookups, event filtering,
duplicate demand, failed activation, disposal, late results, typed calls,
older bundles, wire identities and app rendering. Report retained concepts
as well as removed ones. Fewer exports alone isn't success if ordinary
plugins need more lifecycle code.
