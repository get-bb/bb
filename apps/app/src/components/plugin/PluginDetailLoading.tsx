import { ResourceListState } from "@bb/shared-ui/resource-list";

export function PluginDetailLoading() {
  return (
    <ResourceListState
      state="loading"
      message="Loading plugin"
      layout="detail"
      maxWidthClassName="max-w-5xl"
    />
  );
}
