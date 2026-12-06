import { availableParallelism, freemem, platform, totalmem } from "node:os";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { experimental_execHostFile as execHostFile } from "@get-bb/plugin-sdk/process";
import { concurrencyLimitHostContract } from "./contract.js";
import { hostMemory, parseVmStatAvailableBytes } from "./memory.js";

const VM_STAT_TIMEOUT_MS = 1_000;

async function readMacAvailableBytes(
  signal: AbortSignal,
): Promise<number | null> {
  try {
    const { stdout } = await execHostFile("vm_stat", [], {
      signal,
      timeout: VM_STAT_TIMEOUT_MS,
    });
    return parseVmStatAvailableBytes(stdout);
  } catch {
    return null;
  }
}

export default experimental_defineHostEntry({
  contract: concurrencyLimitHostContract,
  handlers: {
    getCapacity() {
      return { availableParallelism: availableParallelism() };
    },
    async getMemory(_input, context) {
      const availableBytes =
        platform() === "darwin"
          ? await readMacAvailableBytes(context.signal)
          : freemem();
      return hostMemory(totalmem(), availableBytes);
    },
  },
});
