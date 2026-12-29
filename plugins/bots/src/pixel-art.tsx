import type { Look } from "./contract.js";

export const pixelNames = [
  "Sprout",
  "Kitten",
  "Orbit",
  "Axolotl",
  "Bunny",
  "Specter",
];
export const pixelFaces = ["Bright", "Happy", "Sleepy", "Shades"];

export const pixelColors = [
  ["Mint", "#11463f", "#249c80", "#54d6a0", "#acffcf"],
  ["Lime", "#344a1d", "#71a52a", "#b0dd4e", "#efffab"],
  ["Sun", "#643b1b", "#dc8722", "#ffca40", "#fff597"],
  ["Peach", "#773423", "#e46b39", "#ff9856", "#ffd89f"],
  ["Coral", "#70283b", "#de475d", "#ff7675", "#ffd1b9"],
  ["Candy", "#70244f", "#d04d98", "#ff8bc1", "#ffd2e8"],
  ["Lilac", "#422e70", "#8551cc", "#b693ff", "#ebdbff"],
  ["Sky", "#1d3a72", "#4476e4", "#74b5ff", "#c6ebff"],
  ["Lagoon", "#13405a", "#1aa2bf", "#52d7ed", "#c3ffff"],
  ["Slate", "#24283c", "#636985", "#9fa8c4", "#dae4f3"],
] as const;

function layer(rows: string[], top = 0) {
  const paths = new Map<string, string>();
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = row[x];
      if (color !== ".")
        paths.set(color, (paths.get(color) ?? "") + `M${x} ${top + y}h1v1h-1z`);
    }
  });
  return Array.from(paths);
}

const bodies = [
  layer([
    ".........kkk....",
    "....kkk.kgggk...",
    "...kgggkgggtk...",
    "....kttgtttk....",
    "....kkkttkkk....",
    "...kbbbbbbbdk...",
    "..kblllbbbbbbk..",
    "..klbbbbbbbbbk..",
    ".kbbbbbbbbbbbbk.",
    ".kbbbbbbbbbbbbk.",
    ".kbbbbbbbbbbbbk.",
    "kldppbbbbbbppdlk",
    "kdddbbbbbbbbbddk",
    ".kkkddddddddkkk.",
    "...kddkkkkddk...",
    "....kk....kk....",
  ]),
  layer([
    "................",
    "................",
    "..kk........kk..",
    ".klbk......kblk.",
    ".kbbbk....kbbbk.",
    ".kbpbbkkkkbbpbk.",
    ".kbbbbdbbdbbbbk.",
    ".kbbbbdbbdbbbbk.",
    "kbbbbbbbbbbbbbbk",
    "kddbbbbbbbbbbddk",
    "kbbbbbbbbbbbbbbk",
    "kddppllllllppddk",
    ".kbbllllllllbbk.",
    "..kddddddddddk..",
    "...kwwkkkkwwk...",
    "....kk....kk....",
  ]),
  layer([
    ".......kk.......",
    "......kwrk......",
    "......krrk......",
    "......kkkk......",
    "...kkkkkkkkkk...",
    "..kblllllbbbdk..",
    ".kbbbbbbbbbbbbk.",
    ".kbbwwwwwwwwbbk.",
    "klbwwllllllllblk",
    "klbllllllllllblk",
    "kdbllllllllllbdk",
    "kdbppllllllppbdk",
    ".kbbllllllllbbk.",
    "..kddddddddddk..",
    "...kddkkkkddk...",
    "....kk....kk....",
  ]),
  layer([
    "................",
    "................",
    "................",
    "................",
    ".kk..........kk.",
    "kldkkkkkkkkkkdlk",
    "kdbbbllllbbbbbdk",
    ".kkbbbbbbbbbbkk.",
    "kldbbbbbbbbbbdlk",
    "kdbbbbbbbbbbbbdk",
    ".kkbbbbbbbbbbkk.",
    "kldppbbbbbbppdlk",
    "kdbbllllllllbbdk",
    ".kkkddddddddkkk.",
    "...kbbkkkkbbk...",
    "....kk....kk....",
  ]),
  layer([
    "....kk....kk....",
    "...klbk..kblk...",
    "...kbpk..kpbk...",
    "...kbpk..kpbk...",
    "...kbpk..kpbk...",
    "...kbpkkkkpbk...",
    "...kbbbbbbbbk...",
    "..kbbllbbbbbbk..",
    "..kbbbbbbbbbbk..",
    ".kbbbbbbbbbbbbk.",
    ".kbbbbbbbbbbbbk.",
    ".kbppbllllbppbk.",
    "..kbllllllllbk..",
    "...kddddddddk...",
    "...kllkkkkllk...",
    "....kk....kk....",
  ]),
  layer([
    "................",
    "................",
    "......kkkk......",
    "....kkllllkk....",
    "...kbbbbbbbbk...",
    "..kbllbbbbbbbk..",
    "..klbbbbbbbbbk..",
    "..kbbbbbbbbbbk..",
    ".kbbbbbbbbbbbbk.",
    "kbbbbbbbbbbbbbbk",
    "kbbbbbbbbbbbbbbk",
    ".kbppbbbbbbppbk.",
    ".kbbbbbddbbbbbk.",
    "..kdddbddbdddk..",
    "..kdddkddkdddk..",
    "...kkk.kk.kkk...",
  ]),
];

const expressions = [
  {
    open: layer(
      [
        "....we....ew....",
        "....ee....ee....",
        "....ee....ee....",
        ".......ee.......",
        "................",
      ],
      8,
    ),
    shut: layer(
      [
        "................",
        "................",
        "....eee..eee....",
        ".......ee.......",
        "................",
      ],
      8,
    ),
  },
  {
    open: layer(
      [
        ".....e....e.....",
        "....e.e..e.e....",
        "................",
        ".......ee.......",
        ".......rr.......",
      ],
      8,
    ),
    shut: layer(
      [
        "................",
        "................",
        "....eee..eee....",
        ".......ee.......",
        ".......rr.......",
      ],
      8,
    ),
  },
  {
    open: layer(
      [
        "................",
        "................",
        "....eee..eee....",
        ".......eb.......",
        "................",
      ],
      8,
    ),
    shut: layer(
      [
        "................",
        "....eee..eee....",
        "................",
        ".......eb.......",
        "................",
      ],
      8,
    ),
  },
  {
    open: layer(
      [
        "...eeeeeeeeee...",
        "...ewee..eewe...",
        "....ee...eee....",
        ".......ee.......",
        "................",
      ],
      8,
    ),
    shut: layer(
      [
        "...eeeeeeeeee...",
        "...eewe..ewee...",
        "....ee...eee....",
        ".......ee.......",
        "................",
      ],
      8,
    ),
  },
];

export function PixelArt({ look }: { look: Look }) {
  const [kind, tone, face, motion] = look;
  const [, k, d, b, l] = pixelColors[tone];
  const colors: Record<string, string> = {
    k,
    d,
    b,
    l,
    w: "#fffbee",
    e: "#172136",
    p: "#ff8086",
    r: "#ff525d",
    g: "#8fe764",
    t: "#3ab574",
  };
  const { open, shut } = expressions[face];
  function paint(paths: ReturnType<typeof layer>) {
    return paths.map(([color, path]) => (
      <path key={color} fill={colors[color]} d={path} />
    ));
  }
  return (
    <g shapeRendering="crispEdges">
      {paint(bodies[kind])}
      <g className={motion ? "bots-eyes-open" : undefined}>{paint(open)}</g>
      {motion !== 0 && <g className="bots-eyes-shut">{paint(shut)}</g>}
    </g>
  );
}
