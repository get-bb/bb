import { useId } from "react";
import type { Look } from "./contract.js";

export const forms = [
  [
    "Dumpling",
    "M5 61C5 44 18 29 34 23C50 17 52 7 66 10C83 13 79 30 89 45C106 76 85 93 50 93C19 93 4 85 5 61Z",
    56,
  ],
  [
    "Mittens",
    "M7 51Q8 44 10 24C11 5 22 5 33 15L42 23Q51 20 60 22L71 12C82 3 91 8 90 25L90 40C103 69 90 92 53 93C17 95 0 81 7 51Z",
    55,
  ],
  [
    "Twinkle",
    "M6 44C8 35 26 33 32 27C39 20 42 4 54 5C65 6 65 24 72 31C79 38 96 40 96 52C96 64 79 63 70 72C61 81 60 96 47 95C35 94 35 78 28 70C21 62 1 58 6 44Z",
    51,
  ],
  [
    "Drift",
    "M8 37C15 18 33 21 48 14C74 2 92 15 92 36C92 50 79 52 87 65C100 86 79 96 59 89C44 84 36 94 20 88C-1 80 16 61 10 52Q6 44 8 37Z",
    51,
  ],
  [
    "Lop",
    "M6 65Q5 52 21 39C27 34 11 12 25 6C40 0 45 27 51 27C57 27 63 0 77 6C89 12 73 32 79 39C111 72 89 95 51 94C24 94 7 88 6 65Z",
    60,
  ],
  [
    "Wisp",
    "M6 69C5 53 17 49 18 35C20 16 31 9 49 9C70 9 81 23 83 40C85 53 99 66 93 80C86 98 70 82 61 89Q50 99 36 89C21 82 8 97 6 69Z",
    49,
  ],
] as const;
export const hues = [
  ["Jade", "#00b58c", "#11d8a2"],
  ["Lime", "#8bbe10", "#acf039"],
  ["Saffron", "#f39c00", "#ffbf10"],
  ["Tangerine", "#f65a15", "#ff7428"],
  ["Cherry", "#e5304a", "#ff465d"],
  ["Bubblegum", "#eb389f", "#ff65be"],
  ["Iris", "#8551eb", "#aa76ff"],
  ["Azure", "#226af9", "#3598ff"],
  ["Lagoon", "#00a5c5", "#33d7ec"],
  ["Ink", "#20212d", "#474759"],
] as const;

function Eyes({
  face,
  dark,
  small,
}: {
  face: number;
  dark: boolean;
  small: boolean;
}) {
  return [-1, 1].map((side) => {
    const x = side * (small ? 14 : 14.5);
    const h = face === 3 && side === 1 ? 7 : 11.5;
    return (
      <g
        key={side}
        transform={`translate(${x} 0) rotate(${face === 3 ? -10 * side : 0})`}
      >
        {face === 2 || face === 1 ? (
          <path
            d={face === 2 ? "M-7 1Q0 9 7 1" : "M-7 2Q0 -12 7 2"}
            fill="none"
            stroke={dark ? "#171323" : "white"}
            strokeWidth={(dark ? 4 : 5) + (face === 1 ? 1 : 0)}
          />
        ) : dark ? (
          <>
            <ellipse cy="1" rx={small ? 7 : 5.7} ry={h * 0.92} fill="#231635" />
            <ellipse
              cy="-.3"
              rx={small ? 6 : 5.2}
              ry={h * 0.84}
              fill="#120f1d"
            />
            {!small && (
              <ellipse
                cx="-1.4"
                cy={-h * 0.48}
                rx="1.5"
                ry="2.3"
                fill="#746881"
              />
            )}
          </>
        ) : (
          <rect
            x="-7.5"
            y={-h - 1}
            width="15"
            height={2 * h + 2}
            rx="7.5"
            fill="white"
          />
        )}
      </g>
    );
  });
}

function Felt({
  path,
  tone,
  soft,
}: {
  path: string;
  tone: string;
  soft: string;
}) {
  const id = useId();
  return (
    <>
      <defs>
        <radialGradient id={id + "-light"} cx="32%" cy="18%" r="84%">
          <stop stopColor={`color-mix(in srgb,${soft}, white 48%)`} />
          <stop offset=".4" stopColor={soft} />
          <stop offset=".75" stopColor={tone} />
          <stop
            offset="1"
            stopColor={`color-mix(in srgb,${tone}, #101529 38%)`}
          />
        </radialGradient>
        <filter id={id + "-felt"} colorInterpolationFilters="sRGB">
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".65"
            numOctaves="3"
          />
          <feColorMatrix type="saturate" values="0" />
          <feBlend in2="SourceGraphic" mode="overlay" />
          <feComposite in2="SourceAlpha" operator="in" />
        </filter>
      </defs>
      <path d={path} fill={`url(#${id}-light)`} filter={`url(#${id}-felt)`} />
    </>
  );
}

export function SoftArt({ look, small }: { look: Look; small: boolean }) {
  const [shape, color, face, motion] = look;
  const [, path, y] = forms[shape];
  const [, tone, soft] = hues[color];
  const dark = color !== 9;
  const blink = motion !== 0 && face !== 2;
  return (
    <g strokeLinecap="round">
      {!small ? (
        <Felt path={path} tone={tone} soft={soft} />
      ) : (
        <path d={path} fill={soft} />
      )}
      <g transform={`translate(50 ${y}) rotate(-3)`}>
        <g className={motion ? "bots-gaze" : undefined}>
          <g className={blink ? "bots-eyes-open" : undefined}>
            <Eyes face={face} dark={dark} small={small} />
          </g>
          {blink && (
            <g className="bots-eyes-shut">
              <Eyes face={2} dark={dark} small={small} />
            </g>
          )}
        </g>
      </g>
    </g>
  );
}
