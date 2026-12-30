import type { ProviderInfo } from "@bb/domain";
import { readCachedProviderCatalog } from "@/lib/provider-catalog-cache";

type PickerProvider = Pick<ProviderInfo, "id" | "pickerParentId" | "available">;

export function pickerProviders<T extends PickerProvider>(
  providers: readonly T[],
  selected: string,
): readonly T[] {
  if (!providers.some((provider) => provider.pickerParentId)) return providers;
  const variants = new Map<string, T>();
  for (const provider of providers) {
    const parent = provider.pickerParentId;
    if (
      parent &&
      (provider.id === selected ||
        (provider.available && !variants.has(parent)))
    )
      variants.set(parent, provider);
  }
  return providers.flatMap((provider) => {
    const parent = provider.pickerParentId;
    if (parent)
      return variants.get(parent) === provider &&
        !providers.some((p) => p.id === parent)
        ? [provider]
        : [];
    const variant = variants.get(provider.id);
    if (
      variant &&
      (variant.id === selected ||
        (provider.id !== selected && !provider.available))
    )
      return [variant];
    return [provider];
  });
}

export function cachedProviderVariants(): readonly ProviderInfo[] {
  return (readCachedProviderCatalog() ?? []).flatMap(({ info }) =>
    info?.pickerParentId ? [info] : [],
  );
}

export function rememberProviderVariants(
  known: readonly ProviderInfo[],
  providers: readonly ProviderInfo[],
): readonly ProviderInfo[] {
  let next = known;
  for (const provider of providers) {
    if (!provider.pickerParentId) continue;
    const previous = next.find((entry) => entry.id === provider.id);
    if (
      previous?.pickerParentId === provider.pickerParentId &&
      previous.placement === provider.placement
    )
      continue;
    next = [...next.filter((entry) => entry.id !== provider.id), provider];
  }
  return next;
}
