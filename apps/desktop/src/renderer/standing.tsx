import { useEffect, useRef, useState, type FormEvent } from "react";
import { SkeletonRows } from "./skeleton.tsx";
import { FolderCheck } from "lucide-react";
import { grantFolderSchema, type StandingGrant } from "@opendual/protocol";
import type { DesktopApi } from "../shared/bridge.ts";
import { errorText } from "../shared/model-setup.ts";
import { Ability } from "./abilities.tsx";

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The folder a file would be saved in, when it is narrow enough to always allow: named, inside the project, not hidden. */
export function folderOf(input: unknown): string | undefined {
  const path = (input as { path?: unknown } | null)?.path;
  if (typeof path !== "string" || !/[\\/]/.test(path)) return undefined;
  const folder = grantFolderSchema.safeParse(path.replace(/[\\/][^\\/]*$/, ""));
  return folder.success ? folder.data : undefined;
}

export function grantDetail({ expiresAt, perDay, usedToday }: StandingGrant): string {
  return `${expiresAt === null ? "Until you remove it" : `Until ${day.format(expiresAt)}`} · ${usedToday} of ${perDay} saves used in the last 24 hours`;
}

/** The folders a counterpart may save in without asking: what, where, until when, and a way to take it back. */
export function AlwaysAllowed({ api, id, name, writes, working, paused }: {
  api: DesktopApi; id: string; name: string;
  /** It can write in the project folder, which a permission needs. */
  writes: boolean;
  /** Its work can use up saves, so the list is read again when work starts or ends. */
  working: boolean;
  paused: boolean;
}) {
  const [grants, setGrants] = useState<StandingGrant[]>();
  const [folder, setFolder] = useState("");
  const [days, setDays] = useState("30");
  const [perDay, setPerDay] = useState("10");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const changes = useRef(0);
  useEffect(() => {
    if (paused) return;
    let current = true;
    const before = changes.current; // a change made while this loads has the newer list
    void api.standingGrants(id).then((items) => { if (current && before === changes.current) setGrants(items); })
      .catch((error: unknown) => { if (current) setProblem(errorText(error, "Could not load what is always allowed.")); });
    return () => { current = false; };
  }, [api, id, paused, working, writes]);

  async function change(action: () => Promise<StandingGrant[]>, failure: string) {
    setBusy(true);
    setProblem("");
    changes.current++;
    try {
      setGrants(await action());
      return true;
    } catch (error) {
      setProblem(errorText(error, failure));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const place = grantFolderSchema.safeParse(folder);
    if (!place.success) return setProblem("Name a folder inside the project, such as reports/weekly. The whole project and hidden folders always ask.");
    const added = await change(() => api.allowFolder(id, { folder: place.data, days: days ? Number(days) : null, perDay: Number(perDay) }), "Could not allow this folder.");
    if (added) setFolder("");
  }

  return <section className="abilities" aria-labelledby="always-allowed">
    <h3 id="always-allowed">Always allowed</h3>
    <p className="panel-note">Folders {name} can save files in without asking, when you or your routine asked for the work. Promises, sending, and work an app event started still ask every time. Any kind of file counts, scripts included, so choose a folder that only holds results.</p>
    {problem && <p role="alert" className="inline-error">{problem}</p>}
    {!grants && !problem && <SkeletonRows rows={2} compact label="Loading folders" />}
    {grants?.length === 0 && <p className="panel-note">No folders yet.</p>}
    {grants?.map((grant) => <Ability key={grant.id} icon={FolderCheck} name={`Save files in ${grant.folder}`} detail={grantDetail(grant)}>
      <button type="button" className="button button-line" disabled={busy} aria-label={`Stop always allowing ${grant.folder}`}
        onClick={() => void change(() => api.revokeGrant(grant.id), "Could not remove this permission.")}>Remove</button>
    </Ability>)}
    {writes ? <details className="allow-more">
      <summary>Always allow a folder</summary>
      <form onSubmit={(event) => void add(event)}>
        <label>Folder in the project<input required value={folder} maxLength={512} placeholder="reports/weekly" onChange={(event) => setFolder(event.target.value)} /></label>
        <label>For<select value={days} onChange={(event) => setDays(event.target.value)}>
          <option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option><option value="">Until I remove it</option>
        </select></label>
        <label>Most saves a day<input type="number" required min={1} max={100} value={perDay} onChange={(event) => setPerDay(event.target.value)} /></label>
        <button className="button button-primary" disabled={busy || !folder.trim()}>Allow</button>
      </form>
    </details> : <p className="panel-note">Turn on the project folder for {name} to allow one.</p>}
  </section>;
}
