import { useState, type CSSProperties, type ReactNode } from "react";
import type { Area, CounterpartAvatar } from "@opendual/protocol";
import { palette, type Color } from "@opendual/conversation";
import { AvatarPicker, avatarLabel } from "./avatar-picker.tsx";
import { Avatar } from "./identity.tsx";

/** What a bot is: its job and how it looks. How it speaks belongs to the owner's Dual (dual.tsx). */
export interface Persona {
  name: string;
  /** Extra instructions for this bot, if any. */
  style: string;
  /** One per line. */
  responsibilities: string;
  /** The steps, output, evidence rules and limits it follows. */
  playbook: string;
  areaId: string | null;
  color: Color;
  avatar: CounterpartAvatar;
}

export const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

/** A bot's name, area, look and instructions. */
export function PersonaFields({ persona, set, areas = [], templateId, nameOnly, children }: {
  persona: Persona;
  set: (change: Partial<Persona>) => void;
  /** The areas of the owner's work, to choose from. */
  areas?: Area[];
  templateId: string | undefined;
  /** Only the name, colour and avatar: the default Dual's instructions are the owner's Dual itself. */
  nameOnly?: boolean;
  /** More fields, after the name. */
  children?: ReactNode;
}) {
  const [pickingAvatar, setPickingAvatar] = useState(false);
  const avatarProfile = { name: persona.name, color: persona.color, templateId };
  const nameAndColor = <>
    <label>Name<input value={persona.name} maxLength={80} autoFocus onChange={(event) => set({ name: event.target.value })} /></label>
    <div className="wizard-colors" role="radiogroup" aria-label="Signature colour">Signature colour
      <div>{(Object.keys(palette) as Color[]).map((color) => <button type="button" role="radio" key={color} aria-checked={persona.color === color}
        aria-label={color} className="swatch" style={{ "--cp": palette[color] } as CSSProperties} onClick={() => set({ color })} />)}</div>
    </div>
    <div className="wizard-avatar wizard-wide">
      <span className="wizard-avatar-caption">Avatar</span>
      <button type="button" className="wizard-avatar-button" onClick={() => setPickingAvatar(true)}>
        <Avatar profile={avatarProfile} avatar={persona.avatar} size={40} />
        <span className="wizard-avatar-text"><strong>{avatarLabel(persona.avatar)}</strong></span>
        <span className="wizard-avatar-change">Change</span>
      </button>
      {pickingAvatar && <AvatarPicker avatar={persona.avatar} profile={avatarProfile} close={() => setPickingAvatar(false)}
        confirm={(avatar, color) => { set({ avatar, color }); setPickingAvatar(false); }} />}
    </div>
  </>;
  if (nameOnly) {
    return <fieldset>
      <legend>Name, colour and avatar</legend>
      <div className="settings-grid wizard-grid">{nameAndColor}</div>
    </fieldset>;
  }
  return <>
    <fieldset>
      <legend>The bot</legend>
      <div className="settings-grid wizard-grid">
        {nameAndColor}
        {children}
        {areas.length > 0 && <label className="wizard-wide">Area
          <select value={areas.some(({ id }) => id === persona.areaId) ? persona.areaId! : ""} onChange={(event) => set({ areaId: event.target.value || null })}>
            {areas.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}
            <option value="">None</option>
          </select></label>}
      </div>
    </fieldset>
    <fieldset>
      <legend>Its job</legend>
      <div className="settings-grid wizard-grid">
        <label className="wizard-wide">What it handles, one per line
          <textarea rows={3} value={persona.responsibilities} onChange={(event) => set({ responsibilities: event.target.value })} /></label>
        <label className="wizard-wide">How it does the job
          <textarea rows={8} maxLength={6000} placeholder="The steps it takes, what it hands over, what it must check, and what it leaves alone" value={persona.playbook} onChange={(event) => set({ playbook: event.target.value })} /></label>
        <label className="wizard-wide">Anything else it should know (optional)
          <textarea rows={2} maxLength={500} value={persona.style} onChange={(event) => set({ style: event.target.value })} /></label>
      </div>
      <p className="settings-note">Its tone and standards come from your Dual.</p>
    </fieldset>
  </>;
}
