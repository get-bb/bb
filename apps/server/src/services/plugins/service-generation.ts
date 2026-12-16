import { SERVICE_API_VERSION } from "@bb/domain/plugin-service-contract";

type Runtime = "app" | "server" | "host";
export function serviceGeneration(metadata: unknown, runtime: Runtime) {
  if (!metadata || typeof metadata !== "object") return;
  const marked = Object.hasOwn(metadata, "serviceApiVersion");
  const declared = Object.hasOwn(metadata, "serviceManifest");
  const owner = Object.hasOwn(metadata, "v1Owner");
  if (!marked && !declared && !owner) return;
  if (
    marked &&
    Reflect.get(metadata, "serviceApiVersion") !== SERVICE_API_VERSION
  )
    throw Error(
      "Unsupported " +
        runtime +
        " service API; expected " +
        SERVICE_API_VERSION,
    );
  if (!declared)
    throw Error("Missing serviceManifest for " + runtime + " service entry");
  if (runtime === "host" && owner)
    throw Error("A host entry cannot declare v1Owner");
  return SERVICE_API_VERSION;
}

export function declaresServices(raw: string, runtime: Runtime) {
  let metadata: unknown;
  try {
    metadata = JSON.parse(raw);
  } catch {
    return false;
  }
  return serviceGeneration(metadata, runtime) !== undefined;
}
