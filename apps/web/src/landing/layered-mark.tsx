import type { CSSProperties } from "react";
import { useActiveWhileVisible } from "./visibility";

const STEPS = 6;
const DEPTH = 3 * STEPS;

export function LayeredMark() {
  const { ref, active } = useActiveWhileVisible<HTMLDivElement>();
  return (
    <div
      ref={ref}
      className={active ? "mark-study" : "mark-study fw-paused"}
      aria-hidden="true"
    >
      <svg viewBox="-100 -100 690 595" fill="none">
        <defs>
          <path
            id="home-glyph"
            fillRule="evenodd"
            d="M243.173 132.901C209.16 110.325 161.732 109.355 117.39 127.537L138.53 49.419C143.962 29.344 132.062 8.673 111.974 3.291 91.943-2.077 71.348 9.793 65.95 29.816L8.449 243.115 8.431 243.11C-5.35 287.398 2.824 332.057 34.741 360.27 81.38 401.497 162.048 392.94 221.66 343.061 226.111 349.8 231.053 354.963 237.39 360.565 287.404 404.775 376.886 391.327 437.242 330.885 497.598 270.443 506.288 185.578 456.275 141.368 422.463 111.479 370.582 107.952 321.904 127.469L342.81 49.115C348.113 29.238 336.312 8.822 316.441 3.498 296.555-1.831 276.113 9.971 270.785 29.857L243.173 132.901ZM279.815 258.612C282.467 247.201 289.832 224.61 297.282 213.521 323.555 175.201 369.028 158.632 398.847 176.515 428.666 194.398 431.54 239.961 405.266 278.281L404.647 279.174C378.283 316.857 333.288 333.029 303.702 315.286 285.262 304.227 277.126 282.582 279.815 258.612ZM219.168 226.258C218.73 242.98 212.813 261.289 201.226 278.189L200.608 279.083C174.244 316.766 129.249 332.936 99.663 315.193 70.077 297.449 67.626 251.559 93.243 213.428 119.516 175.108 164.988 158.541 194.807 176.423 210.476 185.82 218.698 206.643 219.168 226.258Z"
          />
        </defs>
        <g
          transform="translate(245 195) skewY(-8) scale(.94 .92)"
          stroke="currentColor"
          strokeWidth="2.4"
        >
          {Array.from({ length: DEPTH + 1 }, (_, i) => {
            const depth = (DEPTH - i) / DEPTH;
            return (
              <g
                key={i}
                className={
                  i % STEPS === 0 ? "mark-echo" : "mark-echo mark-between"
                }
                style={{ "--depth": depth } as CSSProperties}
                transform={`translate(${66 * depth - 33} ${54 * depth - 27}) rotate(${4 * depth - 2})`}
              >
                <use
                  href="#home-glyph"
                  fill={i === DEPTH ? "currentColor" : "var(--bg)"}
                  transform="translate(-245 -195)"
                />
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
