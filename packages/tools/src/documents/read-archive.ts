import { MAX_TEXT_ATTACHMENT_CHARS } from "@opendual/protocol";
import { openZip } from "./zip.ts";

const isSkill = (name: string) => /(?:^|[/\\])SKILL\.md$/i.test(name);

/** Collect text in memory. Archive paths are labels and are never used to write files. */
export function archiveText(bytes: Buffer): string {
  const archive = openZip(bytes);
  const names = archive.names.filter((name) => !name.endsWith("/") && !name.startsWith("__MACOSX/"));
  const ordered = [...names.filter(isSkill), ...names.filter((name) => !isSkill(name))];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const sections: string[] = [];
  let length = 0;
  for (const name of ordered) {
    const data = archive.read(name);
    if (!data?.length || data.includes(0)) continue;
    let text: string;
    try {
      text = decoder.decode(data);
    } catch {
      continue;
    }
    // oxlint-disable-next-line no-control-regex -- These control bytes indicate binary data.
    if (!text.trim() || /[\u0001-\u0008\u000E-\u001F]/u.test(text)) continue;
    const header = `--- File: ${JSON.stringify(name)} ---\n`;
    const section = (sections.length ? "\n\n" : "") + header + text;
    const remaining = MAX_TEXT_ATTACHMENT_CHARS - length;
    if (section.length > remaining) {
      // The composer uses the extra character to detect truncation after trimming.
      return sections.join("") + section.slice(0, remaining) + "…";
    }
    sections.push(section);
    length += section.length;
  }
  return sections.join("");
}
