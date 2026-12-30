import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import { Avatar } from "./character";
import type { Dot } from "../contract";
import { dial, type SignalCall, type Phase } from "./voice";
import "./phone.css";

export function Glyph({
  className,
  mic = false,
  muted = false,
}: {
  className?: string;
  mic?: boolean;
  muted?: boolean;
}) {
  return (
    <svg
      className={className}
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {mic ? (
        <>
          <rect x="9" y="2" width="6" height="13" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6" />
          {muted && <path d="M3 3L21 21" />}
        </>
      ) : (
        <path d="M4 3h4l2 5-2.6 2.5a16 16 0 0 0 6.1 6.1L16 14l5 2v4c0 1-1 1.8-2.2 1.6A20 20 0 0 1 2.4 5.2C2.2 4 3 3 4 3Z" />
      )}
    </svg>
  );
}

type Active = {
  thread: string;
  dot: Dot;
  phase: Phase;
  muted: boolean;
  since?: number;
};
export function createPhone(
  signal: SignalCall,
  report: (message: string) => void,
) {
  const listeners = new Set<() => void>();
  const registered = new Map<symbol, { thread: string; dot: Dot }>();
  let targets = new Map<string, Dot>();
  let active: Active | null = null;
  let control: ReturnType<typeof dial> | undefined;
  let mounted = false;
  function publish() {
    targets = new Map();
    if (mounted && !active)
      for (const { thread, dot } of registered.values())
        targets.set(thread, dot);
    for (const notify of listeners) notify();
  }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  function leave() {
    control?.leave();
  }
  return {
    register(thread: string, dot: Dot) {
      const id = Symbol();
      registered.set(id, { thread, dot });
      publish();
      return () => {
        registered.delete(id);
        publish();
      };
    },
    mount() {
      mounted = true;
      publish();
      return () => {
        mounted = false;
        leave();
        publish();
      };
    },
    useTargets() {
      return useSyncExternalStore(subscribe, () => targets);
    },
    useActive() {
      return useSyncExternalStore(subscribe, () => active);
    },
    start(thread: string) {
      const dot = targets.get(thread);
      if (!dot || active) return;
      active = { dot, thread, phase: "Requesting mic", muted: false };
      publish();
      const call = dial(
        thread,
        signal,
        (phase) => {
          if (!active) return;
          const since =
            active.since ?? (phase === "Connected" ? Date.now() : undefined);
          active = { ...active, phase, since };
          publish();
        },
        (error) => {
          active = null;
          control = undefined;
          publish();
          if (error) report(error);
        },
      );
      if (active) control = call;
    },
    mute() {
      if (!active || !control) return;
      active = { ...active, muted: !active.muted };
      control.mute(active.muted);
      publish();
    },
    leave,
  };
}
function Duration({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <span role="timer">
      {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
    </span>
  );
}
type Props = {
  phone: ReturnType<typeof createPhone>;
  open: (thread: string) => void;
};
export function Phone({ phone, open }: Props) {
  const active = phone.useActive();
  useEffect(() => phone.mount(), [phone]);
  return active ? <Card phone={phone} active={active} open={open} /> : null;
}
function Card({ phone, active, open }: Props & { active: Active }) {
  const { thread, dot, phase, muted, since } = active;
  const mute = muted ? "Unmute microphone" : "Mute microphone";
  const card = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; y: number; pointer: number } | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  function move(x: number, y: number) {
    const rect = card.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
  }
  useEffect(() => {
    if (!position) return;
    const resize = () => move(position.left, position.top);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [position]);
  return (
    <aside
      className="dots-call"
      aria-label={"Voice call with " + dot.name}
      style={position}
      ref={card}
    >
      <div
        className="dots-call-heading"
        onPointerDown={(event) => {
          if (
            !event.isPrimary ||
            event.button !== 0 ||
            (event.target instanceof Element && event.target.closest("button"))
          )
            return;
          const rect = card.current?.getBoundingClientRect();
          if (!rect) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
            pointer: event.pointerId,
          };
        }}
        onPointerMove={(event) => {
          const origin = drag.current;
          if (origin?.pointer === event.pointerId)
            move(event.clientX - origin.x, event.clientY - origin.y);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <span className="dots-call-face">
          <Avatar dot={dot} live />
        </span>
        <div className="dots-call-info">
          <button
            type="button"
            title={"Open " + dot.name + " thread"}
            onClick={() => open(thread)}
          >
            {dot.name}
          </button>
          <div className="dots-call-status" role="status">
            <span
              className="dots-call-light"
              data-connected={phase === "Connected"}
              data-muted={muted}
              aria-hidden="true"
            />
            {phase === "Connected" && since !== undefined ? (
              <Duration since={since} />
            ) : (
              phase + "…"
            )}
            {muted && " · Muted"}
          </div>
        </div>
        <svg
          className="dots-call-grip"
          viewBox="0 0 18 24"
          width="18"
          height="24"
          aria-hidden="true"
          fill="currentColor"
        >
          {[6, 12, 18].map((y) => (
            <g key={y}>
              <circle cx="6" cy={y} r="1.4" />
              <circle cx="12" cy={y} r="1.4" />
            </g>
          ))}
        </svg>
      </div>
      <div className="dots-call-controls">
        <button
          type="button"
          title={mute}
          aria-label={mute}
          aria-pressed={muted}
          onClick={phone.mute}
        >
          <Glyph mic muted={muted} />
        </button>
        <button
          type="button"
          className="dots-hangup"
          title="End call"
          aria-label="End call"
          onClick={phone.leave}
        >
          <Glyph />
        </button>
      </div>
    </aside>
  );
}
