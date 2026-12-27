import {
  renderSlot as render,
  type CapturedPluginApp,
  type RenderedSlot,
  type RenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import {
  slotTarget,
  type GraphService,
} from "@get-bb/plugin-sdk/internal/graph-contract";
import type { ComponentType } from "react";
import type { SlotNames, SlotProps } from "../app.js";
import type { SlotData } from "../slot-entries.js";
import type { FakeService, Served, ServedInApp } from "./index.js";
import type {
  ReplaceablePart,
  ReplacementProps,
  Service,
} from "../contract.js";

export * from "@get-bb/plugin-sdk/testing/app";

type AnyFake = Pick<FakeService<Service>, never> & object;
const fake = Symbol.for("bb.plugin.fake-service");
function servedBy(service: object) {
  const {
    service: contract,
    served,
    inApp,
  } = Reflect.get(service, fake) as {
    service: { id: string };
    served?: Served;
    inApp?: ServedInApp;
  };
  if (!served && !inApp)
    throw new TypeError(`"${contract.id}" cannot be called from an app`);
  return { owner: contract.id.split("/")[0]!, served, inApp };
}

/** What a loaded app adds to a slot of another plugin's service, to pass to `renderSlot`. */
export function addedTo<S extends Service, const K extends SlotNames<S>>(
  app: CapturedPluginApp,
  service: S,
  slot: K,
): {
  id: string;
  component: ComponentType<
    S["members"][K] extends { readonly replaceable: ReplaceablePart }
      ? ReplacementProps<SlotProps<S, K>>
      : SlotProps<S, K>
  >;
  /** What the entry says about itself, when the slot carries data. */
  data: SlotData<S, K>;
}[] {
  const target = slotTarget(service as unknown as GraphService, slot);
  const items = Reflect.get(app, "appSlots") as {
    kind: string;
    target?: string;
  }[];
  return items.filter(
    (item) => item.kind === "contribution" && item.target === target,
  ) as never;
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
    rpc: Object.assign({}, rpc, ...fakes.map(({ served }) => served?.handlers)),
    appServices: Object.fromEntries(
      fakes.flatMap(({ inApp }) => (inApp ? [[inApp.key, inApp.model]] : [])),
    ),
  });
  let refreshing = Promise.resolve();
  for (const { owner, served } of fakes)
    served?.invalidated.add((tags) => {
      refreshing = refreshing.then(() =>
        slot.behavior.experimental_invalidateRpc(tags, owner),
      );
    });
  return Object.assign(slot, { settled: () => refreshing });
}
