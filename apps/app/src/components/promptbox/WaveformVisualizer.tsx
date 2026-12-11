import { useEffect, useRef, type RefObject } from "react";
import type { VoiceLevels } from "@/lib/voice-levels";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { cn } from "@bb/shared-ui/lib/utils";

interface WaveformVisualizerProps {
  levels: VoiceLevels | null;
  active: boolean;
  className?: string;
}

const BAR_WIDTH = 3;
const BAR_GAP = 2;
const BAR_PITCH = BAR_WIDTH + BAR_GAP;
const SAMPLE_EVERY_N_FRAMES = 2;
const NOISE_FLOOR = 0.006;
const AMPLITUDE_GAIN = 8;
const AMPLITUDE_GAMMA = 0.6;
const IDLE_AMPLITUDE = 0.06;

function startWaveform(
  canvas: HTMLCanvasElement,
  barsRef: RefObject<number[]>,
  levels: VoiceLevels | null,
  active: boolean,
): (() => void) | undefined {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let color = "currentColor";
  let cssWidth = 0;
  let cssHeight = 0;
  let barCount = 1;
  let midY = 0;
  let maxHalf = 0;
  let edgeFade = 0;

  const measure = () => {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    cssWidth = rect.width;
    cssHeight = rect.height;
    canvas.width = Math.max(1, Math.round(cssWidth * dpr));
    canvas.height = Math.max(1, Math.round(cssHeight * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    color = getComputedStyle(canvas).color || color;
    ctx.strokeStyle = color;
    ctx.lineCap = "round";
    ctx.lineWidth = BAR_WIDTH;
    midY = cssHeight / 2;
    maxHalf = Math.max(0, (cssHeight * 0.95 - BAR_WIDTH) / 2);
    edgeFade = cssWidth * 0.15;
    barCount = Math.max(1, Math.floor(cssWidth / BAR_PITCH));
    if (barsRef.current.length > barCount) {
      barsRef.current = barsRef.current.slice(
        barsRef.current.length - barCount,
      );
    }
  };

  const draw = () => {
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    const bars = barsRef.current;
    for (let i = 0; i < bars.length; i++) {
      const amp = bars[bars.length - 1 - i];
      const cx = cssWidth - BAR_WIDTH / 2 - i * BAR_PITCH;
      if (cx + BAR_WIDTH < 0) break;
      const half = amp * maxHalf;
      ctx.globalAlpha = cx < edgeFade ? Math.max(0.15, cx / edgeFade) : 1;
      ctx.beginPath();
      ctx.moveTo(cx, midY - half);
      ctx.lineTo(cx, midY + half);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };

  const observeResize = (onResize: () => void): (() => void) | null => {
    if (typeof ResizeObserver === "undefined") return null;
    return observeSharedResize(canvas, {
      read: () => undefined,
      write: onResize,
    });
  };

  const redrawOnResize = () => {
    measure();
    draw();
  };

  measure();

  if (!active || levels === null) {
    if (barsRef.current.length === 0) {
      barsRef.current = Array.from({ length: barCount }, () => IDLE_AMPLITUDE);
    }
    draw();
    const unobserve = observeResize(redrawOnResize);
    return () => unobserve?.();
  }

  let frame = 0;
  let rafId = 0;

  const tick = () => {
    if (frame % SAMPLE_EVERY_N_FRAMES === 0) {
      const rms = levels.read();
      if (rms !== null) {
        const boosted = Math.max(0, rms - NOISE_FLOOR) * AMPLITUDE_GAIN;
        const amp = Math.min(1, boosted ** AMPLITUDE_GAMMA);
        const bars = barsRef.current;
        bars.push(amp);
        if (bars.length > barCount) bars.shift();
        draw();
      }
    }
    frame++;
    rafId = requestAnimationFrame(tick);
  };

  const unobserve = observeResize(redrawOnResize);
  rafId = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(rafId);
    unobserve?.();
  };
}

export function WaveformVisualizer({
  levels,
  active,
  className,
}: WaveformVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const barsRef = useRef<number[]>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return startWaveform(canvas, barsRef, levels, active);
  }, [levels, active]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className={cn("block h-full w-full text-foreground", className)}
    />
  );
}
