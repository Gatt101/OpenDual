// The two-piece mascots, drawn once for the desktop and the phone. Each is one bold outline on a 64 grid, sliced along the
// slant of OpenDual's logo. Its eyes look out of a window with the same slant. The apps move the pieces.
import type { Mascot } from "@opendual/protocol";
import { palette } from "./counterpart.ts";

export type MascotPaint = "main" | "second" | "window" | "light";
export interface MascotMark { d: string; fill?: MascotPaint; stroke?: MascotPaint; width?: number }
export interface MascotDrawing {
  outline: string;
  /** Painted around the outline in its own colour, which rounds its corners. */
  edge: number;
  /** The halves of the grid on each side of the slice. The far piece is the smaller one, which slides. */
  near: string;
  far: string;
  window: string;
  /** Drawn around `eyesAt`. */
  eyes: MascotMark[];
  eyesAt: readonly [number, number];
}

interface Body { label: string; outline: string; slice: [number, number]; window: [left: number, top: number, bottom: number]; edge?: number }

const bodies: Record<Mascot["body"], Body> = {
  loaf: { label: "Loaf", outline: "M26 11H40A15 15 0 0 1 55 26V40A15 15 0 0 1 40 55H24A15 15 0 0 1 9 40V28A17 17 0 0 1 26 11Z", slice: [41, 39], window: [14, 22, 40] },
  fern: { label: "Fern", outline: "M10 54V32A22 22 0 0 1 32 10H54V32A22 22 0 0 1 32 54Z", slice: [40, 38], window: [15, 22, 40] },
  tuck: { label: "Tuck", outline: "M10 12L22 21H42L54 12V38A17 17 0 0 1 37 55H27A17 17 0 0 1 10 38Z", slice: [42, 39], window: [15, 26, 43] },
  pip: { label: "Pip", outline: "M9 34A20.5 20.5 0 0 1 46 21.5L60 29L49.5 35A20.5 20.5 0 0 1 29 55H13A4 4 0 0 1 9 51Z", slice: [40, 37], window: [14, 22, 40] },
  puff: { label: "Puff", outline: "M20 54A12 12 0 0 1 12 32A13 13 0 0 1 26 14A14 14 0 0 1 48 22A12.5 12.5 0 0 1 52 46A12 12 0 0 1 41 54Z", slice: [42, 38], window: [15, 24, 42] },
  nook: { label: "Nook", outline: "M11 54V32A21 21 0 0 1 53 32V54Z", slice: [41, 39], window: [15, 24, 42] },
  pear: { label: "Pear", outline: "M31 9C40 9 43 16 45 23C50 28 56 32 56 41C56 51 46 55 32 55S8 51 8 41C8 32 14 28 18 23C20 16 22 9 31 9Z", slice: [42, 40], window: [15, 27, 44] },
  burr: { label: "Burr", outline: "M32.0 10.0L38.0 16.6L46.8 15.4L47.2 24.2L54.7 29.0L49.2 36.0L51.9 44.5L43.2 46.4L39.9 54.6L32.0 50.5L24.1 54.6L20.8 46.4L12.1 44.5L14.8 36.0L9.3 29.0L16.8 24.3L17.2 15.4L26.0 16.6Z", slice: [41, 39], window: [16, 24, 41], edge: 7 },
};

const oval = (x: number, y: number, rx: number, ry = rx) => `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${rx * 2} 0a${rx} ${ry} 0 1 0 ${-rx * 2} 0Z`;
const eyes: Record<Mascot["eyes"], { label: string; marks: MascotMark[] }> = {
  dots: { label: "Open", marks: [{ d: oval(-4.6, 0, 2.2, 3.1) + oval(4.6, 0, 2.2, 3.1), fill: "light" }] },
  glad: { label: "Glad", marks: [{ d: "M-7.6 1.4c1-3.6 5-3.6 6 0M1.6 1.4c1-3.6 5-3.6 6 0", stroke: "light", width: 2.1 }] },
  easy: { label: "Easy", marks: [{ d: "M-8 -.8H-1.4A3.3 3.3 0 0 1 -8 -.8ZM1.4 -.8H8A3.3 3.3 0 0 1 1.4 -.8Z", fill: "light" }] },
  keen: { label: "Keen", marks: [{ d: oval(-4.9, 0, 4) + oval(4.9, 0, 4), fill: "light" }, { d: oval(-4, 0.3, 1.8) + oval(5.8, 0.3, 1.8), fill: "window" }] },
  wink: { label: "Wink", marks: [{ d: oval(-4.6, 0, 2.2, 3.1), fill: "light" }, { d: "M1.8 .6H7.4", stroke: "light", width: 2.1 }] },
  specs: { label: "Specs", marks: [{ d: `${oval(-5, 0, 4.1)}${oval(5, 0, 4.1)}M-1 -.6H1`, stroke: "main", width: 1.7 }, { d: oval(-5, 0, 1.7) + oval(5, 0, 1.7), fill: "light" }] },
};

/** What each choice is called, in the order the pickers show them. */
export const mascotLabels: { [Part in "body" | "second" | "eyes" | "move"]: Record<Mascot[Part], string> } = {
  body: Object.fromEntries(Object.entries(bodies).map(([id, { label }]) => [id, label])) as Record<Mascot["body"], string>,
  second: { ink: "Ink", plum: "Plum", coral: "Coral", sky: "Blue", lilac: "Lilac", lime: "Lime", amber: "Amber" },
  eyes: Object.fromEntries(Object.entries(eyes).map(([id, { label }]) => [id, label])) as Record<Mascot["eyes"], string>,
  move: { calm: "Calm", curious: "Curious", lively: "Lively", still: "Still" },
};

export const mascotWindow = "#1e1e1a";
export const mascotLight = "#faf8f1";
/** Ink turns to paper on a dark screen, where it would disappear. */
export const mascotSecond = (second: Mascot["second"], dark: boolean): string =>
  second === "ink" ? dark ? "#f2e5cc" : mascotWindow : second === "plum" ? "#7664ad" : palette[second];

// The slice runs up and to the right at 55 degrees, as in the logo. `across` points to the far piece.
const along = [0.567, -0.824] as const;
const across = [0.824, 0.567] as const;
const point = ([x, y]: readonly [number, number], down: number, over: number) =>
  `${(x + along[0] * down + across[0] * over).toFixed(1)} ${(y + along[1] * down + across[1] * over).toFixed(1)}`;
const side = (slice: [number, number], over: 1 | -1) =>
  `M${point(slice, -120, 1.25 * over)}L${point(slice, 120, 1.25 * over)}L${point(slice, 120, 120 * over)}L${point(slice, -120, 120 * over)}Z`;

/** Half the stroke that rounds the window's corners. */
const round = 5;

export function drawMascot({ body, eyes: look }: Pick<Mascot, "body" | "eyes">): MascotDrawing {
  const { outline, slice, window: [left, top, bottom], edge = 3 } = bodies[body];
  const inset = round + 3.4;
  const right = (y: number) => slice[0] - across[0] * inset + (y - slice[1] + across[1] * inset) * along[0] / along[1];
  const [high, low] = [top + round, bottom - round];
  return {
    outline, edge, near: side(slice, -1), far: side(slice, 1),
    window: `M${left + round} ${high}H${right(high).toFixed(1)}L${right(low).toFixed(1)} ${low}H${left + round}Z`,
    eyes: eyes[look].marks, eyesAt: [(left + round + (right(high) + right(low)) / 2) / 2, (top + bottom) / 2],
  };
}
export const mascotWindowEdge = round * 2;

/** The look as drawn on a bot of this main colour. Two pieces of one colour would read as one, so a matching second is ink. */
export const worn = (mascot: Mascot, color: string): Mascot => mascot.second === color ? { ...mascot, second: "ink" } : mascot;
