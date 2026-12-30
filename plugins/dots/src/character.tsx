import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Dot } from "../contract";
import { portraitSize } from "./orbit";
import { attach, gesture } from "./renderer";

export function Shimmer() {
  return <span aria-hidden="true" className="dots-shimmer" />;
}
export function OrbitMark() {
  return (
    <svg
      viewBox="0 0 32 32"
      className="dots-portrait dots-mark"
      aria-hidden="true"
    >
      <circle cx="16" cy="16" r="7" fill="currentColor" />
      <ellipse
        cx="16"
        cy="16"
        rx="15"
        ry="6.5"
        transform="rotate(-38 16 16)"
        stroke="currentColor"
        strokeWidth="1.6"
        fill="none"
      />
    </svg>
  );
}
export function Avatar({
  dot,
  live = false,
}: {
  dot?: Dot | null;
  live?: boolean;
}) {
  if (dot === undefined) return <Shimmer />;
  if (!dot?.portrait) return <OrbitMark />;
  return (
    <Character
      key={dot.portrait}
      portrait={dot.portrait}
      live={live}
      name={dot.name}
    >
      <OrbitMark />
    </Character>
  );
}
export function Character({
  portrait,
  name,
  live = false,
  children,
}: {
  portrait: string;
  name: string;
  live?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const ready = playing !== undefined;
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (
      !canvas ||
      typeof window.matchMedia !== "function" ||
      typeof ImageData === "undefined"
    ) {
      setFailed(true);
      return;
    }
    const timeout = window.setTimeout(() => setFailed(true), 45000);
    const detach = attach({
      canvas,
      portrait,
      live,
      unavailable() {
        window.clearTimeout(timeout);
        setFailed(true);
      },
      drawn(value) {
        window.clearTimeout(timeout);
        setPlaying(value);
      },
    });
    return () => {
      window.clearTimeout(timeout);
      detach();
    };
  }, [portrait, live]);
  const face = (
    <>
      {!ready && (failed ? children : <Shimmer />)}
      <canvas
        width={portraitSize}
        height={portraitSize}
        ref={ref}
        aria-hidden="true"
        className="dots-portrait"
        hidden={!ready}
      />
    </>
  );
  return live ? (
    <button
      disabled={!playing}
      type="button"
      aria-label={playing ? "Make " + name + " wave" : name}
      className="dots-react"
      onClick={() => gesture(portrait)}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        gesture(portrait, {
          x: (e.clientX - rect.left) / rect.width,
          y: (e.clientY - rect.top) / rect.height,
        });
      }}
      onPointerLeave={() => gesture(portrait, { x: 0.5, y: 0.5 })}
    >
      {face}
    </button>
  ) : (
    face
  );
}
