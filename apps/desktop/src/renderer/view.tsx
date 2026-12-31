// How much of OpenDual is shown on this device. It changes what is on screen, never what a bot can do or what runs.
import { useId } from "react";

export const views = [
  { id: "easy", label: "Easy", about: "Just your Dual and your chats. Nothing to set up or manage." },
  { id: "standard", label: "Standard", about: "Your Dual, plus an inbox, automations, files and what it remembers." },
  { id: "advanced", label: "Advanced", about: "Everything: a team of bots, models, usage, servers and developer tools." },
] as const;
export type View = (typeof views)[number]["id"];

const KEY = "opendual.view";
/** Whether `view` shows what starts at `from`. */
export const shows = (view: View, from: View): boolean => views.findIndex(({ id }) => id === view) >= views.findIndex(({ id }) => id === from);

/** The view chosen on this device, or undefined when it was never asked. */
export function readView(): View | undefined {
  try {
    const value = localStorage.getItem(KEY);
    return views.find(({ id }) => id === value)?.id;
  } catch { return undefined; }
}
export function saveView(view: View): void {
  try { localStorage.setItem(KEY, view); } catch { /* the choice applies until the window closes */ }
}

/** The view's layout in small: how full the sidebar is, and whether there is a side panel. */
function Thumb({ view }: { view: View }) {
  const all = view === "advanced";
  const bar = (x: number, y: number, width: number, height = 3) => <rect key={`${x}-${y}`} x={x} y={y} width={width} height={height} rx="1.5" fill="currentColor" />;
  return <svg className="view-thumb" viewBox="0 0 96 60" aria-hidden="true">
    <path d={`M28 0V60${all ? "M72 0V60" : ""}`} stroke="currentColor" />
    {Array.from({ length: { easy: 2, standard: 4, advanced: 7 }[view] }, (_, index) => bar(6, 8 + index * 7, 16))}
    {bar(35, 12, all ? 24 : 36)}{bar(35, 19, all ? 30 : 48)}{bar(35, 47, all ? 30 : 54, 6)}
    {all && [0, 1, 2].map((index) => bar(78, 12 + index * 8, 12))}
  </svg>;
}

export function ViewChoice({ view, choose }: { view: View; choose: (view: View) => void }) {
  const name = useId();
  return <div className="setup-kinds" role="radiogroup" aria-label="View">
    {views.map(({ id, label, about }) => <label key={id}>
      <input type="radio" name={name} value={id} checked={view === id} onChange={() => choose(id)} />
      <Thumb view={id} />
      <span><strong>{label}</strong><span>{about}</span></span>
    </label>)}
  </div>;
}
