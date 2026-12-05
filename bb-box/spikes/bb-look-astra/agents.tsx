import { useState } from "react";
import { I, IB, SideLink, go } from "./pieces";
const threads = [
  "Keep machine names after reconnect",
  "Check the setup link",
  "Tighten the install copy",
  "Follow up on the pairing test",
  "Review shared computers",
];
export function ThreadList({ current }: { current: string }) {
  return (
    <div className="side-content">
      <div className="side-label">
        <h3>Threads</h3>
        <I name="down" size={12} />
        <span className="grow" />
        <IB icon="plus" label="Start a new thread" onClick={() => go("new")} />
      </div>
      <div className="project">
        <I name="folder" size={15} />
        bb box
        <I name="down" size={12} />
      </div>
      {threads.map((title, i) => (
        <SideLink
          key={title}
          icon={i % 2 ? "chat" : "spark"}
          label={title}
          selected={!i && current === "thread"}
          to={!i ? "thread" : undefined}
        />
      ))}
      <div className="project">
        <I name="folder" size={15} />
        Field notes
        <I name="down" size={12} />
      </div>
      <SideLink icon="chat" label="Summarize this week" />
      <SideLink icon="chat" label="Draft release notes" />
    </div>
  );
}
function Timeline() {
  return (
    <div className="timeline">
      <div className="reading">
        <div className="user-msg">
          If a computer goes offline and comes back, do we keep the name I gave
          it? Check the reconnect path and the test that covers it.
        </div>
        <article>
          <p>
            I’ll follow the computer record from pairing through reconnect, then
            run the focused test.
          </p>
          <div className="work">
            <details open>
              <summary>
                <I name="terminal" size={14} />
                Ran 2 commands
                <I name="down" size={12} />
              </summary>
              <div className="tool-line">
                <I name="check" size={13} />
                <code>rg "reconnect" apps/machines/src</code>
              </div>
              <div className="tool-line">
                <I name="check" size={13} />
                <code>pnpm test reconnect</code>
              </div>
            </details>
            <div className="tool-result">1 test passed</div>
          </div>
          <p>
            <strong>Yes. The name stays with the computer.</strong> On
            reconnect, Machines updates the existing record rather than adding a
            new one. The display name is only written when you rename it.
          </p>
          <p>
            The reconnect test pairs a computer, renames it to{" "}
            <code>studio</code>, and reconnects with the same identity. Its name
            is still <code>studio</code> after it comes back online.
          </p>
          <div className="receipt">
            <I name="check" size={13} />
            Finished<span>12s</span>
          </div>
        </article>
      </div>
    </div>
  );
}
function Composer({ fresh }: { fresh: boolean }) {
  return (
    <div className="composer-wrap">
      <div className="composer">
        <textarea
          aria-label="Message"
          placeholder={
            fresh
              ? "Ask anything."
              : "Ask for a follow-up. @ to mention files or threads"
          }
        />
        <div className="composer-tools">
          <I name="plus" />
          <span className="model">
            <I name="spark" size={15} />
            Claude Sonnet
            <I name="down" size={12} />
          </span>
          <span className="grow" />
          <I name="mic" />
          <span className="send">
            <I name="send" />
          </span>
        </div>
      </div>
      <div className="context">
        <I name="folder" />
        bb box
        <I name="branch" />
        main
        <span className="grow" />
        <I name="machines" />
        studio
      </div>
    </div>
  );
}
export function Agents({ fresh }: { fresh: boolean }) {
  const [show, set] = useState(false);
  return (
    <div className={"agents " + (fresh ? "fresh" : "")}>
      {!fresh && <Timeline />}
      <div className="reading composer-area">
        {!fresh && (
          <>
            <button
              className="change-strip"
              type="button"
              onClick={() => set(!show)}
            >
              <I name="file" size={15} />
              Working tree clean
              <span className="grow" />
              <I name="branch" size={14} />
              main
              <I name="down" size={12} />
            </button>
            {show && (
              <div className="diff-note">No files changed in this thread.</div>
            )}
          </>
        )}
        <Composer key={fresh ? "new" : "reply"} fresh={fresh} />
      </div>
    </div>
  );
}
