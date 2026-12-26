import type { Client } from "@get-bb/plugin";
import type { PromptHistory as Contract } from "@get-bb/plugin/experimental";
import { createServiceLink, type ServiceLink } from "./plugins/service-link.js";

export type PromptHistory = ServiceLink<Client<typeof Contract>>;

export const createPromptHistory = (): PromptHistory =>
  createServiceLink(
    "Prompt history is off. Turn on the Prompt history plugin to see what you sent.",
  );
