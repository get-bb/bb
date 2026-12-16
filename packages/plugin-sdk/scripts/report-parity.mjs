import { parseArgs } from "node:util";
import { inventory } from "./api-parity.mjs";
import {
  mixedCoverage,
  serviceCoverage,
  serviceEntries,
} from "./service-coverage.mjs";
import { dispatchInventory } from "./dispatch-inventory.mjs";

const { values } = parseArgs({
  options: {
    json: { type: "boolean" },
    services: { type: "boolean" },
    dispatch: { type: "boolean" },
    check: { type: "boolean" },
    prefix: { type: "string" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "pnpm plugin-sdk:parity [--prefix bb.sdk.threads] [--json] [--check] [--dispatch | --services]\nServices emits V1 paths, private service proofs, pending review proposals and mixed-entry decisions as JSON.\nCheck validates parity without scanning plugin consumers. Dispatch emits the Cordis candidate inventory as JSON.",
  );
  process.exit(0);
}
const { rows, issues, preview } = inventory({
  adoption: !values.check && !values.services,
  dispatch: values.dispatch,
});
const match = ({ name }) => !values.prefix || name.startsWith(values.prefix);
const selected = rows.filter(match);
const runtime = selected.filter(
  (r) => r.kind === "method" || r.kind === "property",
);
function counts(items, field) {
  return Object.fromEntries(
    Object.entries(Object.groupBy(items, (r) => r[field])).map(
      ([name, group]) => [name, group.length],
    ),
  );
}
const summary = {
  kinds: counts(selected, "kind"),
  runtime: {
    total: runtime.length,
    experimental: runtime.filter((row) => row.experimental).length,
    availability: counts(runtime, "availability"),
    implementation: counts(runtime, "implementation"),
    compatibility: counts(runtime, "compatibility"),
    ...(values.check
      ? {}
      : {
          referenced: runtime.filter((row) => row.consumers.length).length,
          targetsReferenced: runtime.filter((row) => row.targetConsumers.length)
            .length,
        }),
  },
};
if (
  !selected.length &&
  values.prefix &&
  !((values.json || values.dispatch) && preview.some(match))
)
  issues.push("No matching API: " + values.prefix);
if (values.services) {
  if (values.dispatch) throw Error("Choose --services or --dispatch");
  const result = serviceCoverage(rows);
  const entries = mixedCoverage(serviceEntries());
  issues.push(...result.issues, ...entries.issues);
  const paths = result.paths.filter(match);
  console.log(
    JSON.stringify(
      {
        summary: {
          status: counts(paths, "status"),
          routing: counts(paths, "routing"),
          proposedReviews: counts(
            paths.flatMap((row) => (row.review ? [row.review] : [])),
            "proposal",
          ),
          kind: counts(paths, "kind"),
        },
        paths,
        mixed: entries.mixed,
        issues,
      },
      null,
      2,
    ),
  );
} else if (values.dispatch) {
  const apis = dispatchInventory({ rows, preview }).filter(match);
  console.log(
    JSON.stringify(
      {
        summary: counts(apis, "status"),
        issues,
        adoptionScanned: !values.check,
        apis,
      },
      null,
      2,
    ),
  );
} else if (values.json) {
  console.log(
    JSON.stringify(
      {
        summary,
        issues,
        adoptionScanned: !values.check,
        rows: selected,
        preview: preview.filter(match),
      },
      null,
      2,
    ),
  );
} else {
  console.log("SDK parity:", summary.kinds);
  console.log("Runtime paths:", summary.runtime);
  if (values.prefix) {
    console.log(
      [
        "API",
        "Availability",
        "Disposition",
        "Next",
        "Implementation",
        "Compatibility",
        "Area",
        ...(values.check
          ? []
          : ["Source refs", "Target refs", "Ambiguous refs"]),
      ].join("\t"),
    );
    for (const r of selected)
      console.log(
        [
          r.key,
          r.availability,
          r.disposition,
          r.target ?? "-",
          r.implementation,
          r.compatibility,
          r.area,
          ...(values.check
            ? []
            : [
                r.consumers.join(",") || "-",
                r.targetConsumers.join(",") || "-",
                r.ambiguousConsumers.join(",") || "-",
              ]),
        ].join("\t"),
      );
  } else if (!values.check) {
    console.log(
      "Use --prefix bb.sdk.threads for method details or --json for all records. Consumers are static references, not proof of use.",
    );
  }
  for (const issue of issues) console.error(issue);
}
if (issues.length) process.exitCode = 1;
