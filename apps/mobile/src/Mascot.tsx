// A two-piece mascot. The drawing is shared with the desktop; here each moving part is a layer of its own, so Android moves
// finished pictures instead of drawing them again on every frame.
import { drawMascot, mascotLight, mascotSecond, mascotWindow, mascotWindowEdge, type MascotPaint } from "@opendual/conversation";
import type { Mascot } from "@opendual/protocol";
import type { ReactNode } from "react";
import { Animated } from "react-native";
import Svg, { ClipPath, Defs, G, Path } from "react-native-svg";
import { swing, track, useClock, useStill, type Track } from "./motion";

export type MascotAct = "idle" | "working" | "waiting" | "done";

interface Motion {
  period: number;
  hop?: Track; squash?: Track;
  /** The far piece, in units of the 64 grid. */
  far?: readonly [x: Track, y: Track];
  gaze?: readonly [x: Track, y: Track];
  blink?: Track;
}
const blink = (turns: number) => track(turns, [[0, 1], [0.92, 1], [0.95, 0.1], [0.965, 0.1], [1, 1]]);
const nestle = [swing(1, 0, 0.75), swing(1, 0, -1.1)] as const;
const moves: Record<Mascot["move"], Motion> = {
  calm: { period: 7_000, far: nestle, blink: blink(1) },
  curious: {
    period: 6_000, far: nestle, blink: blink(1),
    gaze: [track(1, [[0, 0], [0.22, 0], [0.28, -2.4], [0.48, -2.4], [0.54, 2.4], [0.74, 2.4], [0.8, 0], [1, 0]]),
      track(1, [[0, 0], [0.22, 0], [0.28, -0.6], [0.48, -0.6], [0.54, 0.6], [0.74, 0.6], [0.8, 0], [1, 0]])],
  },
  lively: {
    period: 5_200, far: nestle, blink: blink(1),
    hop: track(2, [[0, 0], [0.68, 0], [0.8, -3.4], [0.92, 0], [1, 0]]),
    squash: track(2, [[0, 1], [0.6, 1], [0.68, 0.94], [0.8, 1.03], [0.92, 0.97], [1, 1]]),
  },
  still: { period: 5_400, blink: blink(1) },
};
const acts: Record<Exclude<MascotAct, "idle">, Motion> = {
  working: { period: 3_900, far: [swing(3, -1.8, 2), swing(3, 2.6, -2.9)], gaze: [swing(2, -2.4, 2.4), track(1, [[0, 1], [1, 1]])], blink: blink(1) },
  waiting: { period: 3_600, far: [swing(2, 3, 4.8), swing(2, 2.1, 3.3)], gaze: [track(1, [[0, 1.6], [1, 1.6]]), track(1, [[0, 1], [1, 1]])], blink: blink(1) },
  done: { period: 1_600, hop: swing(2, 0, -6), squash: track(2, [[0, 1], [0.25, 0.9], [0.6, 1.05], [1, 1]]) },
};

export function MascotArt({ mascot, color, size, act, dark, held }: {
  mascot: Mascot; color: string; size: number; act: MascotAct; dark: boolean;
  /** Never moves, as one of many choices side by side. */
  held?: boolean;
}) {
  const motion = act === "idle" ? moves[mascot.move] : acts[act];
  // A bot set to Still blinks at rest, and does not act its work out.
  const moving = !useStill() && !held && (act === "idle" || mascot.move !== "still");
  const clock = useClock(motion.period, moving);
  const { outline, edge, near, far, window, eyes, eyesAt: [x, y] } = drawMascot(act === "done" ? { ...mascot, eyes: "glad" } : mascot);
  const second = mascotSecond(mascot.second, dark);
  const paint: Record<MascotPaint, string> = { main: color, second, window: mascotWindow, light: mascotLight };
  const unit = size / 64;
  // At rest the clock stays at 0, where a bot that works or waits still has its pieces apart.
  const at = (path: Track | undefined, rest: number, scale = unit) => path
    ? clock.interpolate({ inputRange: path.inputRange, outputRange: path.outputRange.map((value) => value * scale) }) : rest;
  const layer = { position: "absolute", left: 0, top: 0, width: size, height: size } as const;
  const sheet = (children: ReactNode) => <Svg width={size} height={size} viewBox="0 0 64 64">{children}</Svg>;
  const piece = (side: string, fill: string) => sheet(<>
    <Defs><ClipPath id="side"><Path d={side} /></ClipPath></Defs>
    <G clipPath="url(#side)"><Path d={outline} fill={fill} stroke={fill} strokeWidth={edge} strokeLinejoin="round" /></G>
    {side === near && <Path d={window} fill={mascotWindow} stroke={mascotWindow} strokeWidth={mascotWindowEdge} strokeLinejoin="round" />}
  </>);
  return (
    <Animated.View style={[layer, { transformOrigin: [32 * unit, 56 * unit, 0], transform: [{ translateY: at(motion.hop, 0) }, { scaleY: at(motion.squash, 1, 1) }] }]}>
      <Animated.View style={[layer, { transform: [{ translateX: at(motion.far?.[0], 0) }, { translateY: at(motion.far?.[1], 0) }] }]}>{piece(far, second)}</Animated.View>
      <Animated.View style={layer}>{piece(near, color)}</Animated.View>
      <Animated.View style={[layer, { transform: [{ translateX: at(motion.gaze?.[0], 0) }, { translateY: at(motion.gaze?.[1], 0) }] }]}>
        <Animated.View style={[layer, { transformOrigin: [x * unit, y * unit, 0], transform: [{ scaleY: at(motion.blink, 1, 1) }] }]}>
          {sheet(<G x={x} y={y}>{eyes.map(({ d, fill, stroke, width }) =>
            <Path key={d} d={d} fill={fill ? paint[fill] : "none"} stroke={stroke ? paint[stroke] : undefined} strokeWidth={width} strokeLinecap="round" />)}</G>)}
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}
