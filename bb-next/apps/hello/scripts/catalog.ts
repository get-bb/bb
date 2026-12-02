// Writes api.json, the catalog the platform reads, from src/api.ts.
import { catalogOf } from "@bb-next/app-kit";
import { writeFileSync } from "node:fs";
import { helloApi } from "../src/api.ts";

writeFileSync(
  new URL("../api.json", import.meta.url),
  `${JSON.stringify(catalogOf(helloApi), null, 2)}\n`,
);
