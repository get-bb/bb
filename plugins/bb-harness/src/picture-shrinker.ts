import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
  prepareImage,
  type ImageLimits,
  type ShrunkImage,
} from "./pictures.js";

export const PICTURE_WORKER_FILE_NAME = "picture-worker.js";

export interface PictureJob {
  bytes: Uint8Array;
  limits: ImageLimits;
}

export interface PictureJobResult {
  shown: ShrunkImage | null;
}

export interface PictureShrinker {
  shrink(
    bytes: Uint8Array,
    limits: ImageLimits,
  ): Promise<ShrunkImage | undefined>;
  close(): Promise<void>;
}

export function pictureWorkerUrl(directory: string): URL | undefined {
  const file = join(directory, PICTURE_WORKER_FILE_NAME);
  return existsSync(file) ? pathToFileURL(file) : undefined;
}

export function createPictureShrinker(
  workerUrl: URL | undefined,
): PictureShrinker {
  return workerUrl === undefined
    ? {
        shrink: (bytes, limits) => Promise.resolve(prepareImage(bytes, limits)),
        close: () => Promise.resolve(),
      }
    : workerShrinker(workerUrl);
}

function workerShrinker(workerUrl: URL): PictureShrinker {
  let running: Worker | null = null;
  let last: Promise<unknown> = Promise.resolve();
  let closed = false;

  function inWorker(job: PictureJob): Promise<ShrunkImage | undefined> {
    if (closed) {
      return Promise.reject(new Error("bb harness is stopping"));
    }
    const worker = new Worker(workerUrl, { workerData: job });
    running = worker;
    return new Promise<ShrunkImage | undefined>((resolve, reject) => {
      worker.once("message", (result: PictureJobResult) => {
        resolve(result.shown ?? undefined);
      });
      worker.once("error", reject);
      worker.once("exit", (code) => {
        reject(new Error(`The picture worker stopped with exit code ${code}`));
      });
    }).finally(() => {
      if (running === worker) {
        running = null;
      }
      void worker.terminate();
    });
  }

  return {
    shrink(bytes, limits) {
      const job = last.then(() => inWorker({ bytes, limits }));
      last = job.catch(() => undefined);
      return job;
    },

    async close() {
      closed = true;
      await running?.terminate();
    },
  };
}
