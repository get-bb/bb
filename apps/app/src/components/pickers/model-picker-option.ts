import type { PickerOption } from "@bb/shared-ui/option-picker";

export interface ModelPickerOption extends PickerOption<string> {
  routeProviderId?: string;
  routeProviderLabel?: string;
}

export function routeProviderLabel(
  option: ModelPickerOption,
): string | undefined {
  return option.routeProviderLabel ?? option.routeProviderId;
}

export function hasMultipleRoutes(
  models: readonly ModelPickerOption[],
  more: readonly ModelPickerOption[],
): boolean {
  const firstRoute = (models[0] ?? more[0])?.routeProviderId;
  const differentRoute = (option: ModelPickerOption) =>
    option.routeProviderId !== firstRoute;
  return models.some(differentRoute) || more.some(differentRoute);
}
