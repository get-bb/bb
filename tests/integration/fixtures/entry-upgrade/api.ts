import { defineService, state } from "@get-bb/plugin";
import * as v from "valibot";
export const Messages = defineService("archive/messages", {
  current: state({ user: true, output: v.string() }),
});
