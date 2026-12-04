import type { ReactNode } from "react";
import { MessageActionBar } from "@/components/thread/timeline/MessageActionBar";
import { useStoryMessageActions } from "@/components/thread/timeline/story-message-actions";
import { useStoryPromptDraft } from "@/components/thread/timeline/StoryDraftPromptBox";
import { StoryCard, StoryRow } from "../../../../.ladle/story-card";

export default {
  title: "thread/timeline/Message Action Bar",
};

const STORY_TIMESTAMP = Date.UTC(2026, 8, 30, 16, 5);

function HoverRevealStage({ children }: { children: ReactNode }) {
  return (
    <div className="group/message flex items-center gap-2 [&_button]:opacity-100">
      {children}
    </div>
  );
}

function StoryBar({
  text,
  mobileActionDisplay,
  role,
  withComposer = false,
  canFork,
}: {
  text: string;
  mobileActionDisplay: "inline" | "overflow";
  role: "user" | "assistant";
  withComposer?: boolean;
  canFork?: boolean;
}) {
  const promptDraft = useStoryPromptDraft();
  const actions = useStoryMessageActions({
    role,
    text,
    ...(withComposer ? { composerHost: promptDraft.composerHost } : {}),
    ...(canFork === undefined ? {} : { canFork }),
  });
  return (
    <MessageActionBar
      timestamp={STORY_TIMESTAMP}
      alignment="end"
      mobileActionDisplay={mobileActionDisplay}
      actions={actions}
    />
  );
}

export function Overview() {
  return (
    <>
      <StoryCard>
        <StoryRow label="main timeline" hint="Copy + menu">
          <HoverRevealStage>
            <StoryBar
              role="assistant"
              text="An agent message you can fork or reply to."
              mobileActionDisplay="inline"
              withComposer
              canFork
            />
          </HoverRevealStage>
        </StoryRow>
        <StoryRow label="user message" hint="Copy + menu">
          <HoverRevealStage>
            <StoryBar
              role="user"
              text="A user message you can quote into the composer."
              mobileActionDisplay="overflow"
              withComposer
            />
          </HoverRevealStage>
        </StoryRow>
      </StoryCard>
    </>
  );
}
