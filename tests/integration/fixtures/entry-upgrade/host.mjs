import { appendFileSync } from "node:fs";
import { workerBundle, journal, workerVersion } from "./inputs.js";

const { worker } = await import(workerBundle);
const log = (event) =>
  appendFileSync(journal, workerVersion + " worker-" + event + "\n");
log("start");
export default worker(() => log("stop"));
