#!/usr/bin/env node
// Node warns that NO_COLOR is ignored when FORCE_COLOR is also set, as soon as
// anything loads `node:util`. Static imports are linked before this module's
// body runs, and commander imports `node:util`, so clear NO_COLOR here and
// load the CLI only afterwards.
if (process.env.FORCE_COLOR !== undefined) {
  delete process.env.NO_COLOR;
}

await import("./main.js");
