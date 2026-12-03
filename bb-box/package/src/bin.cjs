#!/usr/bin/env node
// The package's command. Plain CommonJS, so that any Node reads this far and can say what it
// needs; the rest (cli.js) is built for Node 24.
"use strict";

const { name } = require("./package.json");
const major = Number(process.versions.node.split(".")[0]);
if (major < 24) {
  process.stderr.write(
    `${name} needs Node 24 or newer, and this is Node ${process.versions.node}. ` +
      `Install Node 24 from https://nodejs.org and run it again.\n`,
  );
  process.exit(1);
}
import("./cli.js");
