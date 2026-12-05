import { useId, useState } from "react";
import { I, IB, SideLink, go, type Glyph } from "./pieces";

type SectionThread = { title: string; icon: Glyph; route?: "thread" };
const sections: { label: string; threads: SectionThread[] }[] = [
  {
    label: "Threads",
    threads: [
      {
        title: "Keep machine names after reconnect",
        icon: "spark",
        route: "thread",
      },
      { title: "Check the setup link", icon: "chat" },
    ],
  },
  {
    label: "bb box",
    threads: [
      { title: "Tighten the install copy", icon: "spark" },
      { title: "Follow up on the pairing test", icon: "chat" },
      { title: "Review shared computers", icon: "spark" },
    ],
  },
  {
    label: "Field notes",
    threads: [
      { title: "Summarize this week", icon: "chat" },
      { title: "Draft release notes", icon: "chat" },
    ],
  },
];

function ThreadSection({
  label,
  threads,
  current,
}: {
  label: string;
  threads: SectionThread[];
  current: string;
}) {
  const [open, setOpen] = useState(true);
  const id = useId();
  return (
    <section className="thread-section" aria-label={label}>
      <div className="section-head">
        <button
          type="button"
          className="section-toggle"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${open ? "Collapse" : "Expand"} ${label} section`}
          onClick={() => setOpen(!open)}
        >
          {label}
          <I name={open ? "down" : "right"} size={12} />
        </button>
        <span className="section-action">
          <IB
            icon="plus"
            label={`New thread in ${label}`}
            onClick={() => go("new")}
          />
        </span>
      </div>
      <div className="section-threads" hidden={!open} id={id}>
        {threads.map(({ title, icon, route }) => (
          <SideLink
            key={title}
            icon={icon}
            label={title}
            to={route}
            selected={route === current}
          />
        ))}
      </div>
    </section>
  );
}
export function ThreadList({ current }: { current: string }) {
  return (
    <div className="side-content thread-list">
      {sections.map((section) => (
        <ThreadSection key={section.label} {...section} current={current} />
      ))}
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
