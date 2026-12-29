// Which avatar a counterpart shows. A saved choice wins; older profiles get a stable preset from their role or id.
import { counterpartAvatarPresets, type CounterpartAvatar, type CounterpartAvatarPreset, type CounterpartProfile } from "@opendual/protocol";

type AvatarProfile = Pick<Partial<CounterpartProfile>, "avatar" | "id" | "templateId">;

const byTemplate: Record<string, CounterpartAvatarPreset> = {
  personal: "sprout", "senior-developer": "prism", researcher: "orbit", custom: "spark",
  "code-reviewer": "prism", "bug-investigator": "lantern", "test-writer": "totem", "status-reporter": "wave", "ticket-organizer": "pebble", "meeting-follow-up": "ripple",
  "research-analyst": "orbit", "inbox-sorter": "crane", "weekly-planner": "crescent", "account-researcher": "owl", "outreach-writer": "kite", "feedback-organizer": "bloom",
};

/** A legacy profile without a saved avatar keeps one look forever, without needing a data migration. */
export function defaultAvatarPreset(profile: AvatarProfile | undefined): CounterpartAvatarPreset {
  if (profile?.templateId && byTemplate[profile.templateId]) return byTemplate[profile.templateId]!;
  const seed = profile?.id ?? "";
  let hash = 0;
  for (let index = 0; index < seed.length; index++) hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  return counterpartAvatarPresets[hash % counterpartAvatarPresets.length]!;
}

export function avatarOf(profile: AvatarProfile | undefined): CounterpartAvatar {
  return profile?.avatar ?? { kind: "preset", id: defaultAvatarPreset(profile) };
}
