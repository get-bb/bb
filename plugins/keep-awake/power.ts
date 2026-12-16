import { experimental_spawnHostProcess as spawn } from "@get-bb/plugin-sdk/process";
import type { KeepAwakeHostDependencies } from "./controller.js";
export const power: KeepAwakeHostDependencies = {
  pid: process.pid,
  platform: process.platform,
  spawn(command, args, options) {
    return spawn(command, [...args], options);
  },
};
