import { z } from "zod";

export const experimentKeys = [
  "compactExpiredCache",
  "serverMove",
  "connectWebSockets",
  "performanceDiagnostics",
  "pluginUpdates",
  "serverRoutes",
  "inlineVisEmbedAssets",
  "replyToThreads",
  "bbHarness",
  "bots",
  "dots",
  "grokBot",
  "sidebarPagination",
  "storedTimeline",
  "sharing",
] as const;
export const experimentKeySchema = z.enum(experimentKeys);
export type ExperimentKey = z.infer<typeof experimentKeySchema>;

export const experimentsSchema = z.record(experimentKeySchema, z.boolean());
export type Experiments = z.infer<typeof experimentsSchema>;

export const graduatedExperiments = {
  mcpGateway: true,
  reasoningSlider: true,
};

export const reportedExperimentsSchema = z.record(
  z.enum([...experimentKeys, "mcpGateway", "reasoningSlider"]),
  z.boolean(),
);
export type ReportedExperiments = z.infer<typeof reportedExperimentsSchema>;

export const experimentUpdatesSchema = z.partialRecord(
  experimentKeySchema,
  z.boolean(),
);
export type ExperimentUpdates = z.infer<typeof experimentUpdatesSchema>;

export const defaultExperiments: Experiments = {
  compactExpiredCache: false,
  serverMove: false,
  connectWebSockets: false,
  performanceDiagnostics: false,
  pluginUpdates: false,
  serverRoutes: false,
  inlineVisEmbedAssets: false,
  replyToThreads: false,
  bbHarness: false,
  bots: false,
  dots: false,
  grokBot: false,
  sidebarPagination: false,
  storedTimeline: false,
  sharing: false,
};

export const earlyAdopterExperiments: Experiments = {
  compactExpiredCache: true,
  serverMove: false,
  connectWebSockets: false,
  performanceDiagnostics: false,
  pluginUpdates: true,
  serverRoutes: true,
  inlineVisEmbedAssets: true,
  replyToThreads: true,
  bbHarness: true,
  bots: true,
  dots: true,
  grokBot: true,
  sidebarPagination: true,
  storedTimeline: true,
  sharing: false,
};
