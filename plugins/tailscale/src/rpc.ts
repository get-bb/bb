import { defineService, event, method } from "@get-bb/plugin";
import { tailscaleStatusSchema, type TailscaleStatus } from "./types.js";

export const TailscaleService = defineService("bb--tailscale", {
  status: method({ output: tailscaleStatusSchema, alias: "status" }),
  setup: method({ output: tailscaleStatusSchema, alias: "setup" }),
  teardown: method({ output: tailscaleStatusSchema, alias: "teardown" }),
  changed: event(tailscaleStatusSchema, { alias: "tailscale" }),
});

export interface TailscaleControls {
  status(): Promise<TailscaleStatus>;
  setup(): Promise<TailscaleStatus>;
  teardown(): Promise<TailscaleStatus>;
}
