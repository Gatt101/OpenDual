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

/** The path in a link to a file of the project folder, such as project:out/film.mp4. The host checks where it leads. */
export function projectFile(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2_048 || !/^project:/i.test(value)) return;
  try {
    const path = decodeURIComponent(value.slice("project:".length)).replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    return path && !/\p{Cc}/u.test(path) ? path : undefined;
  } catch { /* a stray % */ }
}

/** OpenAI's own sign-in, the only place a ChatGPT sign-in may open. */
export function isOpenAiPage(value: string): boolean {
  const url = URL.parse(value);
  return url?.protocol === "https:" && /(^|\.)(openai|chatgpt)\.com$/.test(url.hostname);
}
