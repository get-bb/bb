import { makeHost } from "@bb/test-helpers/domain-fixtures";
import { StoryCard, StoryRow } from "../testing/story-card";
import { OldServerCopySectionView } from "./old-server-copy";

export default {
  title: "machines/Old Server Copy",
};

const noop = () => {};
const now = Date.parse("2026-09-15T12:00:00Z");

export function OldServerCopy() {
  const lastMove = {
    moveId: "move_1",
    fromHostId: "host_laptop",
    fromHostName: "MacBook Pro",
    toHostId: "host_desk",
    toHostName: "desk",
    completedAt: now - 2 * 24 * 60 * 60_000,
    oldCopyDeletedAt: null,
  };
  return (
    <StoryCard>
      <StoryRow
        label="online"
        hint="the old machine keeps the locked data as a backup until the user deletes it"
      >
        <div className="min-w-0 flex-1">
          <OldServerCopySectionView
            host={makeHost({ id: "host_laptop", name: "MacBook Pro" })}
            lastMove={lastMove}
            onDelete={noop}
          />
        </div>
      </StoryRow>
      <StoryRow
        label="offline"
        hint="deleting runs on that machine, so the action waits for it to come back"
      >
        <div className="min-w-0 flex-1">
          <OldServerCopySectionView
            host={makeHost({
              id: "host_laptop",
              name: "MacBook Pro",
              status: "disconnected",
              lastSeenAt: now - 60 * 60_000,
            })}
            lastMove={lastMove}
            onDelete={noop}
          />
        </div>
      </StoryRow>
    </StoryCard>
  );
}
