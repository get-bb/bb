import {
  describeInterleavings,
  send,
  steer,
  stop,
  type Scenario,
} from "./harness.js";

const scenarios: Scenario[] = [
  {
    name: "steers the agent took but had not read when the turn failed",
    agentReadsSteersLate: true,
    start: "running-turn",
    holdPreparation: false,
    pluginGatedLabels: [],
    pluginHeldLabels: [],
    user: [steer("msg-A"), steer("msg-B")],
    events: ["fail-turn"],
  },
  {
    name: "a steer the agent took but had not read when the user stopped it",
    agentReadsSteersLate: true,
    start: "running-turn",
    holdPreparation: false,
    pluginGatedLabels: [],
    pluginHeldLabels: [],
    user: [steer("msg-A"), stop, send("msg-B")],
    events: [],
  },
  {
    name: "steers a failed turn had not read against the send that starts the next turn",
    agentReadsSteersLate: true,
    start: "running-turn",
    holdPreparation: false,
    pluginGatedLabels: [],
    pluginHeldLabels: [],
    user: [steer("msg-A"), send("msg-B")],
    events: ["fail-turn"],
  },
  {
    name: "a steer the agent took but had not read across a daemon reconnect and a failure",
    agentReadsSteersLate: true,
    start: "running-turn",
    holdPreparation: false,
    pluginGatedLabels: [],
    pluginHeldLabels: [],
    user: [steer("msg-A")],
    events: ["reconnect", "fail-turn"],
  },
];

describeInterleavings(
  "steers an agent answers before it reads them",
  scenarios,
);
