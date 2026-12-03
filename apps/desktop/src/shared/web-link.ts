/** Only ordinary web links may leave the desktop window. */
export function webLink(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2_048 || !/^https?:\/\//i.test(value)) return;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 32 || code === 127 || character === "\\") return;
  }
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (!url.username && !url.password) return url.href;
}
