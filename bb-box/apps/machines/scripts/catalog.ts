// Writes api.json, the catalog the platform reads, from src/api.ts.
import { catalogOf } from "@bb-box/app-kit";
import { writeFileSync } from "node:fs";
import { machinesApi } from "../src/api.ts";

writeFileSync(
  new URL("../api.json", import.meta.url),
  `${JSON.stringify(catalogOf(machinesApi), null, 2)}\n`,
);
