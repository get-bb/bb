import {
  renderSlot as render,
  type RenderedSlot,
  type RenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import {
  withPreviewNames,
  type BbContext,
  type SidebarThreadsState,
} from "@get-bb/plugin-sdk/internal/plain-names";
import type { AnyFake, Served, ServedInApp } from "./start.js";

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

export const nativeViewOptions = ({
  context,
  sidebarThreads,
}: {
  context?: Partial<BbContext> | undefined;
  sidebarThreads?: Partial<SidebarThreadsState> | undefined;
}) => ({
  ...(context && { context: withPreviewNames(context, ["pluginPanel"]) }),
  ...(sidebarThreads && {
    sidebarThreads: withPreviewNames(sidebarThreads, [
      "page",
      "archived",
      "hosts",
    ]) as RenderSlotOptions["sidebarThreads"],
  }),
});

/** Render with `services` answering the calls to other plugins. */
export function renderWith<Props extends object>(
  registration: Parameters<typeof render<Props>>[0],
  props: NoInfer<Props>,
  services: readonly AnyFake[],
  { rpc, ...options }: RenderSlotOptions,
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
