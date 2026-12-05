import * as Option from "effect/Option";

export type EnvironmentThreadStatus =
  | "empty"
  | "cached"
  | "synchronizing"
  | "live"
  | "deleted";

export interface EnvironmentThreadState {
  readonly status: EnvironmentThreadStatus;
  readonly error: Option.Option<string>;
}

export const EMPTY_ENVIRONMENT_THREAD_STATE: EnvironmentThreadState = {
  status: "empty",
  error: Option.none(),
};
