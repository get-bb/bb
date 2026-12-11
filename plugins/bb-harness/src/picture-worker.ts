import { parentPort, workerData } from "node:worker_threads";
import type { PictureJob, PictureJobResult } from "./picture-shrinker.js";
import { prepareImage } from "./pictures.js";

const job = workerData as PictureJob;
const result: PictureJobResult = {
  shown: prepareImage(job.bytes, job.limits) ?? null,
};
parentPort?.postMessage(result);
