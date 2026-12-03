// Writes the two fixtures' api.json: `node catalog.ts`.
import { catalogOf } from "@bb-box/app-kit";
import { writeFileSync } from "node:fs";
import { proberApi } from "./api.ts";

for (const id of ["prober", "other"]) {
  writeFileSync(
    new URL(`../${id}/api.json`, import.meta.url),
    `${JSON.stringify(catalogOf(proberApi(`test.bb.${id}`)), null, 2)}\n`,
  );
}
