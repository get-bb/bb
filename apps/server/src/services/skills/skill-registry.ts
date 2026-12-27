import type { Client } from "@get-bb/plugin";
import type { SkillRegistry as Contract } from "@get-bb/plugin/experimental";
import {
  createServiceLink,
  type ServiceLink,
} from "../plugins/service-link.js";

export type SkillRegistry = ServiceLink<Client<typeof Contract>>;

export const createSkillRegistry = (): SkillRegistry =>
  createServiceLink(
    "The skill registry is off. Turn on the Skills marketplace plugin to find and install skills.",
  );
