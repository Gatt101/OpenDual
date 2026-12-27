// Every model provider in sight, grouped by how the owner gets in, instead of a dropdown.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Server } from "lucide-react";
import { groupOf, presets, type PresetGroup } from "../shared/model-setup.ts";
import { Logo } from "./logo.tsx";

const groups: { id: PresetGroup; label: string }[] = [
  { id: "subscription", label: "Subscriptions" }, { id: "key", label: "API keys" }, { id: "local", label: "Local models" },
];

/**
 * `only` shows one group, for a screen that already asked how. `press` is a click or tap, not a move with the arrow keys.
 * `mine` puts the providers already set up first, the default one before the others. `children` go right below the group
 * that holds the chosen provider, so its settings open next to it.
 */
export function ProviderPicker({ value, pick, press, only, mine = [], computer = "this computer", children }: {
  value: string; pick: (id: string) => void; press?: (id: string) => void; only?: PresetGroup;
  mine?: readonly string[]; computer?: string; children?: ReactNode;
}) {
  const name = useId();
  const details = useRef<HTMLDivElement>(null);
  const adding: Record<PresetGroup, string> = { subscription: "Add a subscription", key: "Add with an API key", local: `Add a model on ${computer}` };
  const shown = [
    { id: "mine", label: "Your providers", items: mine.flatMap((id) => presets.filter((preset) => preset.id === id)) },
    ...groups.filter(({ id }) => !only || id === only).map(({ id, label }) => ({
      id, label: mine.length ? adding[id] : label, items: presets.filter((preset) => groupOf(preset) === id && !mine.includes(preset.id)),
    })),
  ].filter(({ items }) => items.length);
  // The settings move with the choice, and again when a provider that was just set up joins "Your providers".
  const place = `${shown.find(({ items }) => items.some((preset) => preset.id === value))?.id} ${value}`;
  const last = useRef(place);
  useEffect(() => {
    if (last.current !== place) details.current?.scrollIntoView({ block: "nearest" });
    last.current = place;
  }, [place]);
  return <div className="providers" role="radiogroup" aria-label="Provider">
    {shown.map(({ id, label, items }) => <div key={id} role="group" aria-label={label}>
      {!only && <h4>{label}</h4>}
      <div className="provider-grid">
        {items.map((preset) => <label key={preset.id} onClick={(event) => { if (event.detail > 0) press?.(preset.id); }}>
          <input type="radio" name={name} value={preset.id} checked={preset.id === value} onChange={() => pick(preset.id)}
            onKeyDown={(event) => { if (children && event.key === "Enter") event.preventDefault(); /* choosing is not saving */ }} />
          <Logo id={preset.id} name={preset.name} {...(preset.id === "custom" && { icon: Server })} />
          <span>{preset.name}{preset.id === mine[0] && <small>Default</small>}</span>
        </label>)}
        {id === "subscription" && <label>
          <input type="radio" name={name} disabled />
          <Logo id="claude" name="Claude" />
          <span>Claude subscription<small>Not allowed by Anthropic</small></span>
        </label>}
      </div>
      {children && items.some((preset) => preset.id === value) && <div ref={details} className="provider-details">{children}</div>}
    </div>)}
  </div>;
}
