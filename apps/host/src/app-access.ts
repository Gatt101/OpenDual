import { DEFAULT_COUNTERPART_ID, sameLogin, type CounterpartProfile, type MoveAppAccess, type MovedAppAccess, type NameAppAccount } from "@opendual/protocol";
import type { AppConnectionState } from "@opendual/protocol/connect";
import type { AppConnection } from "@opendual/tools/apps";
import { RequestError } from "./request-error.ts";
import type { SqliteStore } from "./sqlite-store.ts";

/**
 * Signing in to an app again makes a new account, and every grant names the old one. This gives the bots and app
 * automations that used `from` the new account instead. Only an account that no longer works, or the same login
 * connected twice, is replaced, and only by a working one of the same app, so this cannot widen what a bot reaches while its own account still works.
 */
export function moveAppAccess(store: SqliteStore, connections: readonly AppConnection[], { from, to }: MoveAppAccess): MovedAppAccess {
  const next = connections.find((item) => item.id === to && item.status === "ACTIVE");
  if (!next) throw new RequestError(409, "That account is not connected yet. Finish signing in first.");
  const old = connections.find((item) => item.id === from);
  if (from === to || (old?.status === "ACTIVE" && !sameLogin(old, next))) throw new RequestError(409, "The old account still works, so nothing was moved.");
  if (old && old.app !== next.app) throw new RequestError(409, "Those accounts are for different apps.");
  const twin = old?.status === "ACTIVE"; // one login: a bot keeps the most it had on either copy
  return store.transaction(() => {
    const bots: string[] = [];
    for (const profile of store.listCounterparts()) {
      const grant = profile.apps?.find((item) => item.account === from && item.app === next.app);
      if (!grant) continue;
      const others = profile.apps!.filter((item) => item !== grant);
      const { label: _old, ...kept } = grant;
      const label = next.alias?.trim().slice(0, 80);
      // Access already given to the new account is the owner's latest word on it, unless both are the same login.
      const apps = others.some((item) => item.account === to)
        ? others.map((item) => twin && item.account === to && grant.access === "write" ? { ...item, access: grant.access } : item) : [...others, { ...kept, account: to, ...(label && { label }) }];
      store.updateCounterpart({ ...profile, apps, revision: profile.revision + 1 });
      bots.push(profile.name);
    }
    const drafts = store.watches.drafts;
    const moved = drafts.all().filter((item) => item.account === from && item.app === next.app);
    let paused = 0;
    for (const state of moved) {
      // A chat has one automation for an account: two would both answer every new item.
      const double = state.enabled && drafts.all().some((item) => item.enabled && item.conversationId === state.conversationId && item.app === state.app && item.account === to);
      if (double) paused += 1;
      drafts.save({ ...state, account: to, enabled: state.enabled && !double, revision: state.revision + 1, skipped: undefined });
    }
    return { bots, automations: moved.length, paused };
  });
}

/** How an app stands for one bot, without saying whose accounts there are. The default Dual uses every account. */
export function connectionFor(connections: readonly AppConnection[], app: string, profile: CounterpartProfile): AppConnectionState {
  const mine = connections.filter((item) => item.app === app);
  const live = mine.filter(({ status }) => status === "ACTIVE");
  return {
    state: live.length ? "connected" : mine.some(({ status }) => ["EXPIRED", "INACTIVE", "REVOKED"].includes(status)) ? "expired" : "none",
    usable: live.some(({ id }) => profile.id === DEFAULT_COUNTERPART_ID || profile.apps?.some((grant) => grant.app === app && grant.account === id)),
  };
}

/** The account to name, after checking that the owner has it and that no other account of the same app has the name. */
export function accountToName(connections: readonly AppConnection[], { account, name }: NameAppAccount): AppConnection {
  const item = connections.find((other) => other.id === account);
  if (!item) throw new RequestError(409, "That account is no longer connected.");
  if (connections.some((other) => other !== item && other.app === item.app && other.alias?.toLowerCase() === name.toLowerCase())) {
    throw new RequestError(409, `Another account of this app is already called ${name}.`);
  }
  return item;
}

/** Gives every bot that may use the account its new name. Answers the bots it changed. */
export function relabelGrants(store: SqliteStore, { account, name }: NameAppAccount): string[] {
  return store.transaction(() => {
    const changed: string[] = [];
    for (const profile of store.listCounterparts()) {
      if (!profile.apps?.some((item) => item.account === account && item.label !== name)) continue;
      const apps = profile.apps.map((item) => item.account === account ? { ...item, label: name } : item);
      store.updateCounterpart({ ...profile, apps, revision: profile.revision + 1 });
      changed.push(profile.id);
    }
    return changed;
  });
}
