// Writes api.json, the catalog the platform reads, from Do Code's contracts (src/api.ts).
import { writeFileSync } from "node:fs";
import { API_NAME, servedOperations } from "../src/api.ts";
import { catalogOf } from "../src/catalog.ts";

writeFileSync(
  new URL("../api.json", import.meta.url),
  `${JSON.stringify(catalogOf(API_NAME, servedOperations()), null, 2)}\n`,
);
