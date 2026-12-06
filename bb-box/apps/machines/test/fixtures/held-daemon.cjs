// The server's computer's daemon, held back while a file `held` is in its home folder (the
// platform's `HOME` in a test), then started: `BB_MACHINES_SERVER_DAEMON` names this file.
const { existsSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const held = join(homedir(), "held");
const cell = new Int32Array(new SharedArrayBuffer(4));
while (existsSync(held)) Atomics.wait(cell, 0, 0, 50);
require("../../../../packages/machine-daemon/dist/daemon.cjs");
