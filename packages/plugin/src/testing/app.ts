import {
  renderSlot as render,
  type RenderedSlot,
  type RenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import type { FakeService, Served } from "./index.js";
import type { Service } from "../contract.js";

export * from "@get-bb/plugin-sdk/testing/app";

type AnyFake = Pick<FakeService<Service>, never> & object;
const fake = Symbol.for("bb.plugin.fake-service");
function servedBy(service: object) {
  const { service: contract, served } = Reflect.get(service, fake) as {
    service: { id: string };
    served?: Served;
  };
  if (!served)
    throw new TypeError(`"${contract.id}" cannot be called from an app`);
  return { owner: contract.id.split("/")[0]!, served };
}

/**
 * Render a captured registration. Calls to a plugin's service are answered by
 * `services`: pass `fakeService(Contract, {…})` for each one the view uses.
 * Refreshing the fake makes the view read again; `settled` waits until it has.
 */
export function renderSlot<Props extends object>(
  registration: Parameters<typeof render<Props>>[0],
  props: NoInfer<Props>,
  {
    services = [],
    rpc,
    ...options
  }: RenderSlotOptions & { services?: readonly AnyFake[] } = {},
): RenderedSlot & { settled(): Promise<void> } {
  const fakes = services.map(servedBy);
  const slot = render<Props>(registration, props, {
    ...options,
    rpc: Object.assign({}, rpc, ...fakes.map(({ served }) => served.handlers)),
  });
  let refreshing = Promise.resolve();
  for (const { owner, served } of fakes)
    served.invalidated.add((tags) => {
      refreshing = refreshing.then(() =>
        slot.behavior.experimental_invalidateRpc(tags, owner),
      );
    });
  return Object.assign(slot, { settled: () => refreshing });
}
