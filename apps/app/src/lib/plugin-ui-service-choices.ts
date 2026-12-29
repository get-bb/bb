import { atom, getDefaultStore } from "jotai";
import { serviceOwner } from "@get-bb/plugin-sdk/internal/graph-contract";
import { pluginPartPicksAtom } from "./plugin-choice-picks";
import { uiProviders, type UiEntry } from "./plugin-ui-services";

export interface UiServiceChoice {
  readonly service: string;
  readonly owner: string;
  readonly providers: readonly string[];
}

export const uiServiceChoicesAtom = atom<readonly UiServiceChoice[]>([]);

const uiServicePicksAtom = atom(
  (get) =>
    new Map(
      Object.entries(get(pluginPartPicksAtom)).flatMap(([service, provider]) =>
        !service.includes(":") && provider.endsWith("/" + service)
          ? [[service, provider.slice(0, -service.length - 1)] as const]
          : [],
      ),
    ),
);

export function uiServiceProviderKey(
  pluginId: string,
  service: string,
): string {
  return `${pluginId}/${service}`;
}

export function readUiServicePicks(): ReadonlyMap<string, string> {
  return getDefaultStore().get(uiServicePicksAtom);
}

export function subscribeUiServicePicks(listener: () => void): () => void {
  const store = getDefaultStore();
  const read = () => JSON.stringify([...store.get(uiServicePicksAtom)].sort());
  let known = read();
  return store.sub(uiServicePicksAtom, () => {
    const picks = read();
    if (picks === known) return;
    known = picks;
    listener();
  });
}

export function publishUiServiceChoices(
  entries: ReadonlyMap<string, UiEntry>,
): void {
  const services = new Set(
    [...entries.values()].flatMap(({ provides }) =>
      provides.map(({ id }) => id),
    ),
  );
  const choices = [...services].sort().flatMap((service) => {
    const providers = uiProviders({ entries }, service);
    return providers.length < 2
      ? []
      : [{ service, owner: serviceOwner(service), providers }];
  });
  const store = getDefaultStore();
  if (
    JSON.stringify(store.get(uiServiceChoicesAtom)) !== JSON.stringify(choices)
  )
    store.set(uiServiceChoicesAtom, choices);
}
