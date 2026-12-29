import { describeInterleavings, send, stop, type Scenario } from "./harness.js";

const scenarios: Scenario[] = [
  {
    name: "a stop while a subagent starts and finishes",
    start: "running-turn",
    holdPreparation: false,
    pluginGatedLabels: [],
    pluginHeldLabels: [],
    user: [stop],
    events: ["subagent"],
  },
  {
    name: "a stop between queued sends while a subagent starts and finishes",
    start: "running-turn",
    holdPreparation: false,
    pluginGatedLabels: [],
    pluginHeldLabels: [],
    user: [send("msg-A"), stop],
    events: ["subagent"],
  },
];

describeInterleavings("stops with subagents", scenarios);
