/** What the Daytona connectors are made with, from the deployment's environment. */
export type DaytonaConfig = {
  readonly apiKey: string | undefined;
  readonly apiUrl: string | undefined;
  readonly target: string | undefined;
  readonly snapshot: string | undefined;
  readonly image: string | undefined;
  /**
   * Minutes after its last activity at which Daytona stops a sandbox itself. 0: never. A
   * sentence instead where the deployment set something that is not a number of minutes.
   */
  readonly autoStopMinutes: number | { readonly wrong: string };
};

/** How long the app leaves a thread's sandbox unused before it stops it, where nothing is set. */
const SANDBOX_IDLE_MS = 15 * 60_000;
/** How far behind the app's own idle stop Daytona's is set, in minutes, where nothing is set. */
const DAYTONA_BEHIND_MINUTES = 15;

/**
 * The minutes Daytona is asked to stop an unused sandbox after. The app stops a thread's
 * sandbox itself once it has gone unused (`DOCODE_SANDBOX_IDLE_MS`); Daytona's stop is for the
 * one the app lost track of, so unless it is set it comes a quarter of an hour after the app's.
 */
function autoStop(value: string | undefined, idle: string | undefined): number | { wrong: string } {
  if (value === undefined) {
    const idleMs = Number(idle ?? SANDBOX_IDLE_MS) || SANDBOX_IDLE_MS;
    return Math.ceil(idleMs / 60_000) + DAYTONA_BEHIND_MINUTES;
  }
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 0) {
    return {
      wrong: `DOCODE_DAYTONA_AUTO_STOP_MINUTES is "${value}". It must be a whole number of minutes, or 0 for Daytona never to stop a sandbox itself.`,
    };
  }
  return minutes;
}

export function readDaytonaConfig(env: Record<string, string | undefined>): DaytonaConfig {
  const optional = (name: string) => (env[name] === "" ? undefined : env[name]);
  return {
    apiKey: optional("DAYTONA_API_KEY"),
    apiUrl: optional("DAYTONA_API_URL"),
    target: optional("DAYTONA_TARGET"),
    snapshot: optional("DOCODE_DAYTONA_SNAPSHOT"),
    image: optional("DOCODE_DAYTONA_IMAGE"),
    autoStopMinutes: autoStop(
      optional("DOCODE_DAYTONA_AUTO_STOP_MINUTES"),
      optional("DOCODE_SANDBOX_IDLE_MS"),
    ),
  };
}

/**
 * What the Daytona connectors need and do not have, in a sentence, or the settings to make a
 * client with.
 */
export function daytonaSettings(config: DaytonaConfig):
  | { lacks: string }
  | {
      settings: {
        apiKey: string;
        apiUrl: string | undefined;
        target: string | undefined;
        snapshot: string | undefined;
        image: string | undefined;
        autoStopMinutes: number;
      };
    } {
  const { apiKey, apiUrl, target, snapshot, image, autoStopMinutes } = config;
  if (apiKey === undefined) return { lacks: "needs DAYTONA_API_KEY" };
  if (typeof autoStopMinutes !== "number") return { lacks: autoStopMinutes.wrong };
  return { settings: { apiKey, apiUrl, target, snapshot, image, autoStopMinutes } };
}
