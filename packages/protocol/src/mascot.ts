// A bot's two-piece mascot, as saved: which character it is, its second colour, its eyes and how it moves. Its main
// colour is the bot's own colour. The drawing is in @opendual/conversation, one for the desktop and the phone.
import { z } from "zod";

export const mascotBodies = ["loaf", "fern", "tuck", "pip", "puff", "nook", "pear", "burr"] as const;
export const mascotSeconds = ["ink", "plum", "coral", "sky", "lilac", "lime", "amber"] as const;
export const mascotEyes = ["dots", "glad", "easy", "keen", "wink", "specs"] as const;
export const mascotMoves = ["calm", "curious", "lively", "still"] as const;

export const mascotSchema = z.strictObject({
  kind: z.literal("mascot"),
  body: z.enum(mascotBodies),
  second: z.enum(mascotSeconds),
  eyes: z.enum(mascotEyes),
  move: z.enum(mascotMoves),
});
export type Mascot = z.infer<typeof mascotSchema>;

/** Sent by apps that can draw mascots. An app from before them refuses a whole list of bots over one it does not know. */
export const MASCOT_HEADER = "opendual-mascots";

type Look = [Mascot["body"], Mascot["second"], Mascot["eyes"], Mascot["move"]];
const byTemplate: Record<string, Look> = {
  "code-reviewer": ["nook", "amber", "specs", "calm"], "bug-investigator": ["burr", "ink", "keen", "curious"],
  "test-writer": ["nook", "plum", "keen", "calm"], "status-reporter": ["puff", "sky", "dots", "lively"],
  "ticket-organizer": ["fern", "plum", "easy", "calm"], "meeting-follow-up": ["fern", "sky", "dots", "curious"],
  "research-analyst": ["tuck", "amber", "specs", "curious"], "inbox-sorter": ["loaf", "plum", "dots", "curious"],
  "weekly-planner": ["puff", "ink", "easy", "calm"], "account-researcher": ["tuck", "lilac", "dots", "curious"],
  "outreach-writer": ["pip", "coral", "keen", "lively"], "feedback-organizer": ["pear", "lime", "glad", "lively"],
};

/** A new bot's first mascot: one that suits its job, or for a job of the owner's own, one that its id picks. */
export function mascotFor({ id = "", templateId = "" }: { id?: string; templateId?: string }): Mascot {
  let hash = 0;
  for (const letter of id) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  const pick = <T,>(from: readonly T[]) => {
    const picked = from[hash % from.length]!;
    hash = Math.floor(hash / from.length);
    return picked;
  };
  const [body, second, eyes, move] = byTemplate[templateId]
    ?? [pick(mascotBodies), pick(mascotSeconds), pick(mascotEyes), pick(mascotMoves.filter((item) => item !== "still"))];
  return { kind: "mascot", body, second, eyes, move };
}
