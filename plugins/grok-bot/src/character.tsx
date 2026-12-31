import { useRef, useState } from "react";
import type { Bot } from "../contract";
import { drawings, type Drawing } from "./shapes";

const lemon = "#ffd400";

function Body({ shape, drawing }: { shape: string; drawing: Drawing }) {
  if (shape === "snowflake")
    return (
      <g fill="none" strokeWidth={11} strokeLinecap="round">
        {[0, 60, 120, 180, 240, 300].map((turn) => (
          <path
            key={turn}
            d={drawing.body}
            stroke="currentColor"
            transform={"rotate(" + turn + " 50 50)"}
          />
        ))}
        <circle cx={50} cy={50} r={14} stroke="currentColor" />
      </g>
    );
  return (
    <path
      d={drawing.body}
      stroke="currentColor"
      strokeWidth={drawing.outline ?? 0}
      strokeLinejoin="round"
    />
  );
}
function Extras({ parts }: { parts: Drawing["behind"] }) {
  return parts?.map(({ path, color }) => (
    <path key={color} d={path} fill={color} />
  ));
}
export function Avatar({
  bot,
  mood = "still",
}: {
  bot?: Bot | null;
  mood?: "still" | "idle" | "working";
}) {
  const shape = bot?.shape ?? "blob";
  const drawing = drawings[shape];
  const color = drawing.color ?? bot?.color ?? undefined;
  const [x, y] = drawing.eyes ?? [50, 50];
  const size = drawing.size ?? 1;
  return (
    <svg
      className="grok-bot-character"
      viewBox="0 0 100 100"
      data-shape={shape}
      data-mood={mood}
      style={{ color }}
      aria-hidden="true"
    >
      <g className="grok-bot-body" fill="currentColor">
        <Extras parts={drawing.behind} />
        <Body shape={shape} drawing={drawing} />
        <Extras parts={drawing.front} />
        <g
          className="grok-bot-gaze"
          fill={
            !color
              ? "var(--background)"
              : color === lemon
                ? "#1c1c1c"
                : "#ffffff"
          }
        >
          <g className="grok-bot-eyes">
            {[-1, 1].map((side) => (
              <rect
                key={side}
                x={x + side * 11.5 * size - 5.25 * size}
                y={y - 12.5 * size}
                width={10.5 * size}
                height={25 * size}
                rx={5.25 * size}
              />
            ))}
          </g>
        </g>
      </g>
    </svg>
  );
}
export function LiveAvatar({ bot, working }: { bot: Bot; working: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [hopping, setHopping] = useState(false);
  function look(x: number, y: number) {
    ref.current?.style.setProperty("--look-x", x.toFixed(1) + "px");
    ref.current?.style.setProperty("--look-y", y.toFixed(1) + "px");
  }
  return (
    <button
      ref={ref}
      type="button"
      className="grok-bot-live"
      aria-label={"Make " + bot.name + " hop"}
      data-hopping={hopping || undefined}
      onClick={() => setHopping(true)}
      onAnimationEnd={(e) => {
        if (e.animationName === "grok-bot-hop") setHopping(false);
      }}
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        look(
          ((e.clientX - box.left) / box.width - 0.5) * 30,
          ((e.clientY - box.top) / box.height - 0.5) * 24,
        );
      }}
      onPointerLeave={() => {
        ref.current?.style.removeProperty("--look-x");
        ref.current?.style.removeProperty("--look-y");
      }}
    >
      <Avatar bot={bot} mood={working ? "working" : "idle"} />
    </button>
  );
}
