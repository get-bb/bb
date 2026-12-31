import type { Shape } from "../contract";

type Point = [number, number];
export type Drawing = {
  body: string;
  eyes?: Point;
  size?: number;
  outline?: number;
  color?: string;
  behind?: { path: string; color: string }[];
  front?: { path: string; color: string }[];
};

const disc = (x: number, y: number, r: number) =>
  "M" +
  (x - r) +
  " " +
  y +
  ("a" + r + " " + r + " 0 1 1 " + 2 * r + " 0") +
  ("a" + r + " " + r + " 0 1 1 " + -2 * r + " 0Z");
const discs = (...all: [number, number, number][]) =>
  all.map((d) => disc(...d)).join("");
const ring = (count: number, distance: number, turn = 0): Point[] =>
  Array.from({ length: count }, (_, i) => {
    const angle = ((i / count) * 360 + turn - 90) * (Math.PI / 180);
    return [50 + distance * Math.cos(angle), 50 + distance * Math.sin(angle)];
  });
function pill(width: number, height: number) {
  const r = Math.min(width, height) / 2;
  const [w, h] = [width / 2 - r, height / 2 - r];
  const arc = "a" + r + " " + r + " 0 0 1 ";
  return (
    "M" +
    (50 - w) +
    " " +
    (50 - h - r) +
    "h" +
    2 * w +
    (arc + r + " " + r + "v" + 2 * h + arc + -r + " " + r) +
    ("h" + -2 * w + arc + -r + " " + -r + "v" + -2 * h) +
    (arc + r + " " + -r + "Z")
  );
}
function soft(points: Point[], radius: number) {
  const toward = ([x, y]: Point, [a, b]: Point) => {
    const length = Math.hypot(a - x, b - y);
    const t = Math.min(radius, length / 2) / length;
    return (x + (a - x) * t).toFixed(1) + " " + (y + (b - y) * t).toFixed(1);
  };
  return (
    points
      .map((p, i) => {
        const before = points[(i + points.length - 1) % points.length];
        const after = points[(i + 1) % points.length];
        return (
          (i ? "L" : "M") +
          toward(p, before) +
          ("Q" + p[0].toFixed(1) + " " + p[1].toFixed(1) + " ") +
          toward(p, after)
        );
      })
      .join("") + "Z"
  );
}
const star = (count: number, outer: number, inner: number) => {
  const dips = ring(count, inner, 180 / count);
  return ring(count, outer).flatMap((tip, i) => [tip, dips[i]]);
};
const round = (x: number, y: number) =>
  "M" +
  (50 - x) +
  " 50a" +
  x +
  " " +
  y +
  " 0 1 1 " +
  2 * x +
  " 0" +
  ("a" + x + " " + y + " 0 1 1 " + -2 * x + " 0Z");
const flakeArm = "M50 50V9M50 24L39 14M50 24L61 14";

export const drawings: Record<Shape, Drawing> = {
  blob: { body: disc(50, 50, 41) },
  pebble: { body: round(44, 40) },
  bean: {
    body: "M44 7C65 4 80 24 83 48C86 74 74 93 54 93C34 93 30 80 26 66C22 54 15 48 16 33C17 18 28 9 44 7Z",
    eyes: [50, 51],
    size: 0.85,
  },
  egg: {
    body: "M50 7C69 7 83 34 83 57C83 79 69 93 50 93S17 79 17 57C17 34 31 7 50 7Z",
    eyes: [50, 53],
  },
  squircle: {
    body: "M50 9C81 9 91 19 91 50S81 91 50 91 9 81 9 50 19 9 50 9Z",
  },
  tablet: { body: pill(94, 62), size: 0.9 },
  capsule: { body: pill(58, 90), size: 0.85 },
  cylinder: {
    body: "M15 27C15 14 31 8 50 8S85 14 85 27V73C85 86 69 92 50 92S15 86 15 73Z",
  },
  hex: { body: soft(ring(6, 47), 10) },
  gem: {
    body: "M50 6C64 6 94 36 94 50S64 94 50 94 6 64 6 50 36 6 50 6Z",
  },
  crystal: {
    body: soft(
      [
        [50, 2],
        [77, 22],
        [77, 78],
        [50, 98],
        [23, 78],
        [23, 22],
      ],
      4,
    ),
    size: 0.7,
  },
  wedge: {
    body: soft(
      [
        [50, 0],
        [101, 90],
        [-1, 90],
      ],
      32,
    ),
    eyes: [50, 62],
    size: 0.85,
  },
  shield: {
    body: "M50 7C67 7 88 11 88 26C88 58 66 94 50 94S12 58 12 26C12 11 33 7 50 7Z",
    eyes: [50, 47],
    outline: 4,
  },
  dome: {
    body: "M50 16C77 16 95 43 95 66C95 79 87 84 76 84H24C13 84 5 79 5 66C5 43 23 16 50 16Z",
    eyes: [50, 52],
    size: 0.85,
  },
  arch: {
    body: "M50 7C68 7 80 21 80 39V79C80 88 75 93 66 93H34C25 93 20 88 20 79V39C20 21 32 7 50 7Z",
    size: 0.8,
  },
  cloud: {
    body: discs(
      [27, 60, 21],
      [74, 61, 21],
      [50, 64, 25],
      [39, 36, 24],
      [66, 38, 21],
    ),
    size: 0.85,
  },
  teardrop: {
    body: "M50 4C64 4 86 42 86 60C86 80 70 95 50 95S14 80 14 60C14 42 36 4 50 4Z",
    eyes: [50, 60],
    size: 0.85,
  },
  leaf: {
    body: "M50 6C64 6 86 34 86 50S64 94 50 94 14 66 14 50 36 6 50 6Z",
    size: 0.8,
    outline: 6,
  },
  square: {
    body: soft(
      [
        [11, 11],
        [89, 11],
        [89, 89],
        [11, 89],
      ],
      14,
    ),
  },
  sparkle: {
    body: "M50 2C61 2 62 25 69 31S98 39 98 50 75 63 69 69 61 98 50 98 38 75 31 69 2 61 2 50 25 37 31 31 39 2 50 2Z",
    eyes: [46, 54],
    size: 0.65,
  },
  clover: {
    body: discs(
      [32, 32, 23],
      [68, 32, 23],
      [32, 68, 23],
      [68, 68, 23],
      [50, 50, 24],
    ),
    size: 0.9,
  },
  flower: {
    body:
      ring(6, 29)
        .map(([x, y]) => disc(x, y, 18))
        .join("") + disc(50, 50, 30),
    size: 0.85,
  },
  heart: {
    body: "M50 93C36 93 5 60 5 35C5 18 18 8 31 8C40 8 46 12 50 17C54 12 60 8 69 8C82 8 95 18 95 35C95 60 64 93 50 93Z",
    eyes: [50, 45],
    size: 0.85,
  },
  house: {
    body: soft(
      [
        [50, 2],
        [93, 38],
        [93, 93],
        [7, 93],
        [7, 38],
      ],
      15,
    ),
    eyes: [50, 58],
  },
  star: { body: soft(star(6, 51, 31), 11), size: 0.75 },
  pumpkin: {
    behind: [{ path: "M46 22L42 6L52 2L56 20Z", color: "#3f3f46" }],
    body: discs(
      [27, 56, 23],
      [73, 56, 23],
      [40, 55, 32],
      [60, 55, 32],
      [50, 56, 34],
    ),
    eyes: [50, 54],
    size: 0.9,
  },
  turkey: {
    behind: [
      { path: discs([13, 58, 11], [87, 58, 11]), color: "#7a3b16" },
      { path: discs([16, 38, 13], [84, 38, 13]), color: "#c03a2b" },
      { path: discs([29, 21, 14], [71, 21, 14]), color: "#f07a24" },
      { path: disc(50, 15, 14), color: "#f5b52e" },
    ],
    body: disc(50, 59, 35),
    eyes: [50, 56],
    size: 0.8,
    front: [{ path: "M45 70H55L50 78Z", color: "#f5b52e" }],
  },
  snowflake: {
    body: flakeArm,
    color: "#8fa8c8",
    eyes: [50, 50],
    size: 0.65,
  },
};
