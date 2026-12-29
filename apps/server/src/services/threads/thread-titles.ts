import type { Client } from "@get-bb/plugin";
import type { ThreadTitles as Contract } from "@get-bb/plugin/bb-only";
import {
  createServiceLink,
  type ServiceLink,
} from "../plugins/service-link.js";

type Api = Client<typeof Contract>;
export type ThreadTitles = ServiceLink<Api>;
export type TitleRequest = Parameters<Api["suggest"]>[0];
export type TitleSuggestion = Awaited<ReturnType<Api["suggest"]>>;

export const createThreadTitles = (): ThreadTitles =>
  createServiceLink(
    "Thread titles are off. Turn on the Threads plugin to get one.",
  );
