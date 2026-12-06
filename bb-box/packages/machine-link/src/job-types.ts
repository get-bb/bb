/** How a job stands: still going, ended, or gone with nothing to say how it ended. */
export type JobState =
  | { readonly state: "running" }
  | {
      readonly state: "exited";
      readonly exitCode: number;
      /** Its time limit stopped it. */
      readonly timedOut: boolean;
      /** How long it ran, as the computer it ran on measured it, where it said. */
      readonly ranMs?: number;
    }
  /** Neither running nor ended: the machine stopped under it, or its folder was removed. */
  | { readonly state: "lost" };

/** What following a job for a while came to. */
export type JobFollowed = JobState & {
  /** What it printed while it was followed. */
  readonly output: string;
  /** How many bytes of its log have been read so far: where the next look starts. */
  readonly next: number;
  /** Whether its folder is still there. A short job that ended while followed leaves none. */
  readonly kept: boolean;
};

export type JobFollowOptions = {
  /** How long to wait for it to end. Zero looks once. */
  readonly waitMs: number;
  readonly signal?: AbortSignal;
  /** Receives what it prints as it arrives, where the machine can say so before the wait ends. */
  readonly onOutput?: (text: string) => void;
  /**
   * Remove the job's folder if it ended while followed and printed no more than this. For a
   * command somebody waited for, whose output they then have.
   */
  readonly removeUnder?: { readonly bytes: number; readonly lines: number };
};

export type JobStart = {
  /** Names its folder. Letters, digits, `-` and `_`. */
  readonly id: string;
  readonly command: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** How long it may run before it is stopped. */
  readonly lifeMs: number;
};

/**
 * Commands that outlive the call that started them. A job runs in a session of its own with
 * what it prints going to a log in its folder, so it can be left, looked in on, and stopped.
 */
export interface MachineJobs {
  /** Start a job and follow it. It carries on when the wait ends first. */
  start(job: JobStart, follow: JobFollowOptions): Promise<JobFollowed>;
  /** Follow a job from `from` bytes into its log. */
  follow(
    id: string,
    options: JobFollowOptions & { readonly from: number },
  ): Promise<JobFollowed>;
  /** Ask a job and everything it started to stop; they are killed a few seconds later. */
  stop(id: string): Promise<void>;
  /** How each job stands and how much it has printed, in one look. */
  check(
    ids: readonly string[],
  ): Promise<Record<string, JobState & { readonly size: number }>>;
  /** Remove the folders of jobs that are over. */
  remove(ids: readonly string[]): Promise<void>;
  /** The file a job's output is written to. */
  log(id: string): string;
}
