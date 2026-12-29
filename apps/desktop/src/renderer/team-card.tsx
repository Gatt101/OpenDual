import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { CounterpartProfile, TeamPart } from "@opendual/protocol";
import { teamStates } from "@opendual/conversation";
import type { DesktopApi } from "../shared/bridge.ts";
import { Avatar } from "./identity.tsx";

/** Who does what in a request that was shared out. Each part opens the chat it is done in, where its questions are. */
export function TeamCard({ api, runId, live, profiles, open }: {
  api: DesktopApi; runId: string; live: boolean; profiles: readonly CounterpartProfile[]; open: (counterpartId: string, conversationId: string) => void;
}) {
  const [parts, setParts] = useState<TeamPart[]>([]);
  useEffect(() => {
    let current = true;
    // A read that fails leaves the last known state; the next one, a moment later, puts it right.
    const read = () => void api.team(runId).then((found) => { if (current && found) setParts(found); }).catch(() => {});
    read();
    const timer = live ? setInterval(read, 3_000) : undefined;
    return () => { current = false; clearInterval(timer); };
  }, [api, runId, live]);
  return parts.length ? <TeamParts parts={parts} profiles={profiles} open={open} /> : null;
}

export function TeamParts({ parts, profiles, open }: { parts: readonly TeamPart[]; profiles: readonly CounterpartProfile[]; open: (counterpartId: string, conversationId: string) => void }) {
  return <ul className="team-card" aria-label="Who does what">
    {parts.map((part) => <li key={part.runId}>
      <button type="button" data-state={part.state} onClick={() => open(part.counterpartId, part.conversationId)}>
        <Avatar profile={profiles.find(({ id }) => id === part.counterpartId)} size={28} state={part.state === "working" || part.state === "waiting" ? part.state : "idle"} pleased={part.state === "done"} />
        <span className="app-text"><strong>{part.name}</strong><small>{part.title}</small></span>
        <em>{teamStates[part.state]}</em>
        <ChevronRight aria-hidden="true" />
      </button>
    </li>)}
  </ul>;
}
