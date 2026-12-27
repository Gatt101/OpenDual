import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Logo, logoOf } from "../src/renderer/logo.tsx";
import { ProviderPicker } from "../src/renderer/provider-picker.tsx";
import { presets } from "../src/shared/model-setup.ts";

it("shows every provider at once, with the saved one chosen and Claude's plan closed", () => {
  const html = renderToStaticMarkup(<ProviderPicker value="gemini" pick={() => {}} />);
  expect([...html.matchAll(/value="([^"]+)"/g)].map(([, id]) => id).sort()).toEqual(presets.map(({ id }) => id).sort());
  expect(html).toMatch(/value="gemini"[^>]*checked=""|checked=""[^>]*value="gemini"/);
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(html).toContain("Custom server");
  expect(html).toMatch(/disabled=""[^>]*\/>.*Claude subscription/);
  expect(renderToStaticMarkup(<ProviderPicker value="ollama" pick={() => {}} only="local" />).match(/type="radio"/g)).toHaveLength(2);
});

it("puts the providers already set up first, with the chosen one's settings right below them", () => {
  const pick = (value: string) => renderToStaticMarkup(<ProviderPicker value={value} mine={["codex", "openai"]} pick={() => {}}><p>Its settings</p></ProviderPicker>);
  expect([...pick("openai").matchAll(/value="([^"]+)"/g)].map(([, id]) => id)).toHaveLength(presets.length);
  expect(pick("openai")).toMatch(/Your providers.*ChatGPT subscription<small>Default<\/small>.*OpenAI<\/span>.*Its settings.*Add with an API key/);
  expect(pick("groq")).toMatch(/Add with an API key.*Its settings.*Add a model on this computer/);
  expect(pick("groq").match(/Its settings/g)).toHaveLength(1);
});

it("uses a logo where there is one, and the first letter where there is not", () => {
  expect(logoOf("googlecalendar")).toBeTruthy();
  expect(renderToStaticMarkup(<Logo id="gmail" name="Gmail" />)).toContain("<img");
  expect(renderToStaticMarkup(<Logo id="groq" name="Groq" />)).toContain("<img");
  expect(renderToStaticMarkup(<Logo id="unknown" name="Unknown" />)).toMatch(/>U<\/span>/);
  for (const { id } of presets.filter(({ id }) => id !== "custom" && !id.startsWith("opencode"))) expect(logoOf(id), id).toBeTruthy();
});

it("ships logos that are only drawings: nothing that runs or loads from elsewhere", () => {
  const folder = new URL("../src/renderer/logos/", import.meta.url);
  const files = readdirSync(folder).filter((file) => file.endsWith(".svg"));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const svg = readFileSync(new URL(file, folder), "utf8");
    expect(svg, file).not.toMatch(/<script|<image|<foreignObject|\son\w+=|href="(?!#)|url\((?!["']?#)|@import/i);
  }
});
