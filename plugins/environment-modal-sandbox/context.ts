import {
  Background,
  Cli,
  Environments,
  Files,
  Hosts,
  Storage,
  Terminals,
  Threads,
} from "@get-bb/plugin";
import {
  EnvironmentProviders,
  MachineProviders,
} from "@get-bb/plugin/experimental";
import type { ServerContext } from "@get-bb/plugin/server";
import type { SETTING_DESCRIPTORS } from "./configuration.js";
import { ModalSandbox } from "./contract.js";

export const inject = [
  Background,
  Cli,
  EnvironmentProviders,
  Environments,
  Files,
  Hosts,
  MachineProviders,
  Storage,
  Threads,
] as const;

export const optional = [Terminals] as const;

export const provides = [ModalSandbox] as const;

export type ModalContext = ServerContext<
  typeof inject,
  typeof provides,
  typeof optional,
  typeof SETTING_DESCRIPTORS
>;
