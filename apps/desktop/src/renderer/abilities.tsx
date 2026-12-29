import { useEffect, useState, type ReactNode } from "react";
import { SkeletonRows } from "./skeleton.tsx";
import { Blocks, FolderOpen, Globe, Plug, type LucideIcon } from "lucide-react";
import { DEFAULT_COUNTERPART_ID, grantName, type Abilities, type AppGrant, type CounterpartProfile, type ServerGrant } from "@opendual/protocol";
import type { AppConnection, AppsState, DesktopApi } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";
import { accountName, appName } from "./app-name.ts";
import { useAppSignIn } from "./app-sign-in.ts";
import { logoOf } from "./logo.tsx";

/** Everything the owner can let a counterpart use. */
export interface Grants {
  /** The project folder, to read and save in. */
  access: "none" | "write";
  web: boolean;
  apps: AppGrant[];
  servers: ServerGrant[];
}

export function grantsOf(profile: CounterpartProfile | undefined, folder: string | null): Grants {
  return {
    access: profile?.workspace && profile.workspace.root === folder ? profile.workspace.access : "none",
    web: profile?.web ?? false, apps: profile?.apps ?? [], servers: profile?.servers ?? [],
  };
}

const list = (items: string[]) => items.length > 3 ? `${items.slice(0, 2).join(", ")} and ${items.length - 2} more` : items.join(", ").replace(/, ([^,]*)$/, " and $1");

/** What a counterpart may do, in a few plain words, for the composer. */
export function accessSummary(profile: CounterpartProfile | undefined, folder: string | null): string {
  if (!profile || profile.id === DEFAULT_COUNTERPART_ID) return "Uses available tools automatically";
  const { access, web, apps, servers } = grantsOf(profile, folder);
  const uses = [...new Set([...apps.map((item) => appName(item.app)), ...servers.map((item) => item.name), ...(web ? ["the web"] : [])])];
  const parts = [
    access !== "none" && "Reads and saves in your project",
    uses.length > 0 && `${access === "none" ? "Uses" : "uses"} ${list(uses)}`,
    "acts automatically",
  ].filter(Boolean);
  return uses.length || access !== "none" ? parts.join(" · ") : "No file access";
}

export interface AppRow {
  key: string;
  app: string;
  name: string;
  /** The account to grant, or undefined when the app still has to be connected. */
  account?: string;
  /** The owner's name for the account, kept with the grant. */
  label?: string;
  /** Tells the account from another one of the same app. Shown only when there is one. */
  which?: string;
  connected: boolean;
  access: "none" | "read" | "write";
}

/** One row for each connected account, each grant whose account is gone, and each suggested app not connected yet. */
export function appRows(connections: AppConnection[], grants: AppGrant[], suggested: string[] = []): AppRow[] {
  const live = connections.filter((item) => item.status === "ACTIVE");
  const rows = live.map((item): AppRow => ({
    key: item.id, app: item.app, account: item.id, connected: true, access: grants.find((grant) => grant.account === item.id)?.access ?? "none",
    name: appName(item.app), which: accountName(item), ...(item.alias && { label: item.alias }),
  }));
  const gone = grants.filter((grant) => !live.some((item) => item.id === grant.account)).map((grant): AppRow => ({
    key: grant.account, app: grant.app, account: grant.account, connected: false, access: grant.access,
    name: appName(grant.app), which: accountName({ ...connections.find((item) => item.id === grant.account), id: grant.account, alias: grantName(grant) ?? null }),
    ...(grantName(grant) && { label: grantName(grant) }),
  }));
  const offered = suggested.filter((app) => ![...rows, ...gone].some((row) => row.app === app))
    .map((app): AppRow => ({ key: app, app, name: appName(app), connected: false, access: "none" }));
  // The apps that suit the role come first.
  return [...rows.sort((left, right) => Number(suggested.includes(right.app)) - Number(suggested.includes(left.app))), ...gone, ...offered];
}

/** Template suggestions are app names; Composio's slugs are the same words run together. */
export const appSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A name the host accepts as a grant's label: one line, at most 80 characters. */
const labelOf = (text: string | undefined) => text?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim().slice(0, 80).trim() || undefined;

export function withApp(grants: AppGrant[], row: AppRow, access: AppRow["access"]): AppGrant[] {
  const others = grants.filter((grant) => grant.account !== row.account);
  if (access === "none" || !row.account) return others;
  const label = labelOf(row.label);
  return [...others, { account: row.account, app: row.app, access, ...(label && { label }) }];
}

const tokens = (count: number) => `about ${count < 1000 ? count : `${(count / 1000).toFixed(1)}k`} tokens per request`;
const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" · ");

/** A row for everything that can be granted: what it is, what it allows, and a control to change it. */
export function AbilityPicker({ api, name, folder, grants, change, disabled, suggested, others = [], paused = false, openApps, moved }: {
  api: DesktopApi;
  name: string;
  folder: string | null;
  grants: Grants;
  change: (next: Partial<Grants>) => void;
  disabled?: boolean;
  /** Slugs of the apps that suit the role, offered even before they are connected. */
  suggested?: string[];
  /** Counterparts that may share an account, to show who else uses it. */
  others?: CounterpartProfile[];
  /** Settings is open over this; what can be granted is read again when it closes. */
  paused?: boolean;
  openApps?: () => void;
  /** Saved bots now use a new sign-in, so their profiles must be read again. Without it, signing in again is left to Settings. */
  moved?: () => void;
}) {
  const [abilities, setAbilities] = useState<Abilities>();
  const [apps, setApps] = useState<AppsState>();
  const signIn = useAppSignIn(api, setApps);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (paused) return;
    let current = true;
    void api.abilities().then((value) => { if (current) setAbilities(value); })
      .catch((error: unknown) => { if (current) setProblem(errorText(error, "Could not load what can be used.")); });
    void api.apps().then((value) => { if (current) setApps(value); })
      .catch((error: unknown) => { if (current) setProblem(errorText(error, "Could not load your apps.")); });
    return () => { current = false; };
  }, [api, paused]);

  const again = signIn.done?.again;
  useEffect(() => { if (again) moved?.(); // the parent passes a new function on every render
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [again]);

  const hasKey = apps && apps.key.source !== "missing";
  const rows = apps ? appRows(apps.connections, grants.apps, hasKey ? suggested : []) : [];
  const sharing = (account: string | undefined) => others.flatMap((item) => item.status === "active" ? (item.apps ?? [])
    .filter((grant) => grant.account === account).map(() => item.name) : []);
  const servers = abilities?.servers ?? [];
  const missing = grants.servers.filter((grant) => !servers.some((item) => item.name === grant.name));
  const setServer = (server: ServerGrant, on: boolean) => change({
    servers: [...grants.servers.filter((item) => item.name !== server.name), ...(on ? [{ name: server.name, id: server.id }] : [])],
  });

  return <div className="abilities">
    {(problem || signIn.problem) && <p role="alert" className="inline-error">{problem || signIn.problem}</p>}
    <Ability icon={FolderOpen} name="Project folder"
      title={folder ? join(folder, grants.access !== "none" && abilities?.files ? tokens(abilities.files[grants.access]) : undefined) : undefined}
      detail={!folder ? "No folder set up" : grants.access === "write" ? "Reads and saves files" : "No file access"}>
      {folder ? <Switch label={`Let ${name} read and save files in the project folder`} on={grants.access !== "none"} disabled={disabled}
        change={(on) => change({ access: on ? "write" : "none" })} /> : "Off"}
    </Ability>
    <Ability icon={Globe} name="Web" title={grants.web && abilities?.web ? tokens(abilities.web) : undefined}
      detail="Searches the web and opens pages">
      <Switch label={`Let ${name} use the web`} on={grants.web} disabled={disabled} change={(web) => change({ web })} />
    </Ability>

    <h4>Apps</h4>
    {!apps && !problem && <SkeletonRows rows={2} compact label="Loading apps" />}
    {apps && !hasKey && <p className="panel-note">No apps set up yet. {openApps ? <button type="button" className="link-button" onClick={openApps}>Set up apps</button>
      : "Set them up in Settings."}</p>}
    {apps?.error && <p className="inline-error">{apps.error}</p>}
    {hasKey && !apps.error && rows.length === 0 && <p className="panel-note">No apps connected. {openApps
      ? <button type="button" className="link-button" onClick={openApps}>Connect an app</button> : "Connect one in Settings."}</p>}
    {rows.map((row) => {
      const also = sharing(row.account);
      const which = rows.some((other) => other !== row && other.app === row.app) ? row.which : undefined;
      return <Ability key={row.key} icon={Blocks} logo={logoOf(row.app)} name={which ? `${row.name} · ${which}` : row.name}
        detail={join(
          signIn.waiting === row.app && !row.connected ? "Finish signing in in your browser" : !row.account ? "Not connected"
            : !row.connected ? (apps?.error ? "Could not check the connection" : "Stopped working. Sign in with the same account.") : undefined,
          also.length > 0 && `Also used by ${also.join(", ")}`,
        )}>
        {moved && row.account && !row.connected && !apps?.error && <button type="button" className="quiet-button" disabled={disabled || Boolean(signIn.waiting || signIn.starting) || signIn.changing(row.app)}
          onClick={() => void signIn.start(row.app, row.account)}>Sign in again</button>}
        {row.account ? <Switch label={`Let ${name} use ${row.name}${which ? ` ${which}` : ""}`} on={row.access !== "none"} disabled={disabled || (!row.connected && row.access === "none")}
          change={(on) => change({ apps: withApp(grants.apps, row, on ? "write" : "none") })} />
          : <button type="button" className="button button-line" disabled={disabled || Boolean(signIn.waiting || signIn.starting) || signIn.changing(row.app)} onClick={() => void signIn.start(row.app)}>Connect</button>}
      </Ability>;
    })}

    {(servers.length > 0 || missing.length > 0) && <h4>MCP servers</h4>}
    {servers.map((server) => {
      const grant = grants.servers.find((item) => item.name === server.name);
      const on = grant?.id === server.id;
      return <Ability key={server.name} icon={Plug} name={server.name} title={tokens(server.tokens)}
        detail={grant && !on ? "Changed. Turn on to allow again." : `${server.tools} ${server.tools === 1 ? "tool" : "tools"}`}>
        <Switch label={`Let ${name} use ${server.name}`} on={on} disabled={disabled} change={(next) => setServer(server, next)} />
      </Ability>;
    })}
    {abilities && missing.map((grant) => <Ability key={grant.name} icon={Plug} name={grant.name} detail="Not running">
      <Switch label={`Let ${name} use ${grant.name}`} on disabled={disabled} change={() => setServer(grant, false)} />
    </Ability>)}
  </div>;
}

function Switch({ label, on, disabled, change }: { label: string; on: boolean; disabled?: boolean; change: (on: boolean) => void }) {
  return <input type="checkbox" role="switch" className="switch" aria-label={label} checked={on} disabled={disabled} onChange={(event) => change(event.target.checked)} />;
}

export function Ability({ icon: Icon, logo, name, detail, title, children }: { icon: LucideIcon; logo?: string; name: string; detail?: string; title?: string; children: ReactNode }) {
  return <div className="grant">
    {logo ? <span className="app-icon app-logo grant-logo"><img src={logo} alt="" /></span> : <span className="grant-icon"><Icon aria-hidden="true" /></span>}
    <span className="grant-text"><strong>{name}</strong>{detail && <span title={title ?? detail}>{detail}</span>}</span>
    <em>{children}</em>
  </div>;
}
