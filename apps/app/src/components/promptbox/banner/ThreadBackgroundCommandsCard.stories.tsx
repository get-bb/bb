import { useState } from "react";
import type { TimelineWorkflowWorkRow } from "@bb/server-contract";
import { ThreadBackgroundCommandsCard } from "../../../../../../plugins/thread-page/src/activity/ThreadBackgroundCommandsCard";
import {
  backgroundCommandRow,
  backgroundScriptRow,
} from "@/test/fixtures/thread-timeline-rows";
import { StoryCard, StoryRow } from "../../../../.ladle/story-card";
import { FauxComposer, ResponsiveStage } from "./banner-story-stages";

export default {
  title: "promptbox/banner/Background Commands Card",
};

const runningCommand = (
  args: Parameters<typeof backgroundCommandRow>[0],
): TimelineWorkflowWorkRow =>
  backgroundCommandRow({
    status: "pending",
    taskStatus: "running",
    stoppable: true,
    summary: null,
    ...args,
  });

const single: TimelineWorkflowWorkRow[] = [
  runningCommand({
    id: "thr_fixture:bg:tail-dev-log",
    description: "Poll all CI runs for batching head until completion",
    startedAt: Date.now() - 8_000,
  }),
];

const many: TimelineWorkflowWorkRow[] = [
  runningCommand({
    id: "thr_fixture:bg:dev-server",
    description: "Run the dev server",
    startedAt: Date.now() - 26_000,
  }),
  runningCommand({
    id: "thr_fixture:bg:watch-tests",
    description: "Watch and re-run tests",
    startedAt: Date.now() - 12_000,
  }),
  runningCommand({
    id: "thr_fixture:bg:tail-log",
    description: "Tail the dev server log",
    startedAt: Date.now() - 4_000,
  }),
];

const longCommand: TimelineWorkflowWorkRow[] = [
  runningCommand({
    id: "thr_fixture:bg:ladle",
    description:
      "cd /Users/fixture/.bb/plugins/environment-git-worktree/host-data/worktrees/thr_fixture-1/bb/apps/app && (pnpm exec ladle serve --port 61234 > $TMPDIR/ladle.log 2>&1 &) ; for i in $(seq 1 40); do curl -s localhost:61234/meta.json >/dev/null && break; sleep 2; done",
    startedAt: Date.now() - 74_000,
  }),
];

const runningScript = (
  args: Parameters<typeof backgroundScriptRow>[0],
): TimelineWorkflowWorkRow =>
  backgroundScriptRow({
    status: "pending",
    taskStatus: "running",
    stoppable: true,
    summary: null,
    ...args,
  });

const script: TimelineWorkflowWorkRow[] = [
  runningScript({
    id: "thr_fixture:bg:script-suite",
    description: "Running the integration suite",
    startedAt: Date.now() - 134_000,
    script: {
      jobId: "j_42",
      startedAt: null,
      currentCall: 'bash {"machine":"bee","command":"pnpm test"}',
      lastNotice: "arm64 failed; other checks still running",
      outputTail:
        "building packages\n@bb/server: 412 passed\n@bb/app: 83 passed, 1 failed\n",
      outputBytes: 2_114,
      result: null,
    },
  }),
];

const longScript: TimelineWorkflowWorkRow[] = [
  runningScript({
    id: "thr_fixture:bg:script-long",
    description: "Merging the new uploader and testing the result",
    startedAt: Date.now() - 200_000,
    script: {
      jobId: "j_44",
      startedAt: null,
      currentCall:
        'bash {"machine":"bee","timeout_seconds":600,"command":"pnpm install && pnpm exec turbo run build test typecheck"}',
      lastNotice: null,
      outputTail:
        '{"name":"bee","online":true,"access":"full access","platform":"linux","homeDirectory":"/home/fixture","madeByThisThread":false}',
      outputBytes: 127,
      result: null,
    },
  }),
];

const quietScript: TimelineWorkflowWorkRow[] = [
  runningScript({
    id: "thr_fixture:bg:script-quiet",
    description: "Waiting for the deploy to finish",
    startedAt: Date.now() - 9_000,
  }),
];

const mixedActivity: TimelineWorkflowWorkRow[] = [
  ...script,
  runningScript({
    id: "thr_fixture:bg:script-bisect",
    description: "Bisecting the flaky test",
    startedAt: Date.now() - 41_000,
    script: {
      jobId: "j_43",
      startedAt: null,
      currentCall:
        'bash {"machine":"bee","command":"git bisect run pnpm test"}',
      lastNotice: null,
      outputTail: null,
      outputBytes: 0,
      result: null,
    },
  }),
  runningCommand({
    id: "thr_fixture:bg:dev-server-2",
    description: "Run the dev server",
    startedAt: Date.now() - 26_000,
  }),
  {
    ...runningCommand({
      id: "thr_fixture:bg:agent",
      description: "Review the uploader change",
      startedAt: Date.now() - 18_000,
      model: "opus",
    }),
    taskType: "local_agent",
  },
];

function ExpandableCard({
  commands,
  startExpanded = false,
}: {
  commands: TimelineWorkflowWorkRow[];
  startExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(startExpanded);
  return (
    <div className="flex flex-col gap-2">
      <ThreadBackgroundCommandsCard
        commands={commands}
        isExpanded={expanded}
        onToggle={() => setExpanded((value) => !value)}
        onStop={() => {}}
      />
      <FauxComposer />
    </div>
  );
}

export function Overview() {
  return (
    <StoryCard>
      <StoryRow
        label="single"
        hint="compact: summarized and expandable; wide: detailed single line"
      >
        <ResponsiveStage>
          <ExpandableCard commands={single} />
        </ResponsiveStage>
      </StoryRow>
      <StoryRow
        label="multiple (collapsed)"
        hint="summary + newest command; click to expand"
      >
        <ResponsiveStage>
          <ExpandableCard commands={many} />
        </ResponsiveStage>
      </StoryRow>
      <StoryRow
        label="multiple (expanded)"
        hint="expanded: every running command is a row with its duration and Stop"
      >
        <ResponsiveStage>
          <ExpandableCard commands={many} startExpanded />
        </ResponsiveStage>
      </StoryRow>
      <StoryRow
        label="script (collapsed)"
        hint="wide: description, elapsed time and Stop on one line; compact: the count only; opens for what it is doing"
      >
        <ResponsiveStage>
          <ExpandableCard commands={script} />
        </ResponsiveStage>
      </StoryRow>
      <StoryRow
        label="script (expanded)"
        hint="the call it waits for, the last thing it said with notify(), and the end of its output"
      >
        <ResponsiveStage>
          <ExpandableCard commands={script} startExpanded />
        </ResponsiveStage>
      </StoryRow>
      <StoryRow
        label="script with long text (expanded)"
        hint="the title and the call it waits for truncate until selected; output wraps between words"
      >
        <ResponsiveStage>
          <ExpandableCard commands={longScript} startExpanded />
        </ResponsiveStage>
      </StoryRow>
      <StoryRow
        label="script that printed nothing (expanded)"
        hint="says so instead of an empty box"
      >
        <ResponsiveStage>
          <ExpandableCard commands={quietScript} startExpanded />
        </ResponsiveStage>
      </StoryRow>
      <StoryRow
        label="scripts, a command and an agent (expanded)"
        hint="mixed kinds share one card, so each row shows its icon; only scripts have details"
      >
        <ResponsiveStage>
          <ExpandableCard commands={mixedActivity} startExpanded />
        </ResponsiveStage>
      </StoryRow>
      <StoryRow
        label="long command (expanded)"
        hint="rows truncate the command on one line; select it to read all of it"
      >
        <ResponsiveStage>
          <ExpandableCard commands={longCommand} startExpanded />
        </ResponsiveStage>
      </StoryRow>
    </StoryCard>
  );
}
