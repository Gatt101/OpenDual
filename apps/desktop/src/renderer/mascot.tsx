import { useId, type CSSProperties } from "react";
import { drawMascot, mascotLight, mascotSecond, mascotWindow, mascotWindowEdge, type MascotPaint } from "@opendual/conversation";
import type { Mascot } from "@opendual/protocol";

/** A two-piece mascot. style.css moves its groups: the whole, the far piece, the gaze and the blink. */
export function MascotArt({ mascot, color }: { mascot: Mascot; color: string }) {
  const id = useId();
  const { outline, edge, near, far, window, eyes, eyesAt } = drawMascot(mascot);
  // Ink follows the theme, which only the style sheet knows.
  const second = mascot.second === "ink" ? "var(--mascot-ink)" : mascotSecond(mascot.second, false);
  const paint: Record<MascotPaint, string> = { main: color, second, window: mascotWindow, light: mascotLight };
  const shape = (fill: string) => <path d={outline} strokeWidth={edge} style={{ fill, stroke: fill } as CSSProperties} />;
  return <svg className="mascot-art" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <clipPath id={`${id}near`}><path d={near} /></clipPath>
    <clipPath id={`${id}far`}><path d={far} /></clipPath>
    <g className="mascot-all">
      <g className="mascot-far"><g clipPath={`url(#${id}far)`}>{shape(second)}</g></g>
      <g clipPath={`url(#${id}near)`}>{shape(color)}</g>
      <path d={window} fill={mascotWindow} stroke={mascotWindow} strokeWidth={mascotWindowEdge} />
      <g transform={`translate(${eyesAt.join(" ")})`}><g className="mascot-gaze"><g className="mascot-eyes">
        {eyes.map(({ d, fill, stroke, width }) => <path key={d} d={d} fill={fill ? paint[fill] : "none"} stroke={stroke && paint[stroke]} strokeWidth={width} />)}
      </g></g></g>
    </g>
  </svg>;
}
