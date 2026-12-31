import TestRenderer, { act } from "react-test-renderer";
import { expect, it } from "vitest";
import { opened } from "./screens.tsx";
import { Markdown, markdownParts } from "../src/markdown";

it("keeps a long address inside its sentence, where it wraps with the words, and opens it", async () => {
  const url = "https://drive.example.com/file/d/1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7/view?usp=sharing";
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(<Markdown text={`It is on Drive: ${url}. I sent [the video](${url}).`} />); });
  const texts = tree.root.findAll((node) => (node.type as unknown) === "Text");
  // A box inside text is laid out on its own on Android, over the lines around it.
  for (const text of texts) expect(text.findAll((node) => typeof node.type === "string" && (node.type as string) !== "Text")).toEqual([]);
  const links = texts.filter(({ props }) => props.accessibilityRole === "link");
  expect(links.map(({ children }) => children)).toEqual([[url], ["the video"]]);
  for (const { props } of links) await act(async () => { props.onPress(); });
  expect(opened).toEqual([url, url]);
  await act(async () => tree.unmount());
});

/** What a reply shows: its words in order, and the links that open. */
async function shown(text: string) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(<Markdown text={text} />); });
  const words = (node: TestRenderer.ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(words).join("");
  const texts = tree.root.findAll((node) => (node.type as unknown) === "Text");
  const inText = (node: TestRenderer.ReactTestInstance | null): boolean => Boolean(node) && ((node!.type as unknown) === "Text" || inText(node!.parent));
  opened.length = 0;
  for (const { props } of texts.filter(({ props }) => props.accessibilityRole === "link")) await act(async () => { props.onPress(); });
  const result = { lines: texts.filter(({ parent }) => !inText(parent)).map(words), all: words(tree.root), links: [...opened],
    scrolls: tree.root.findAll((node) => (node.type as unknown) === "ScrollView").length };
  await act(async () => tree.unmount());
  return result;
}

it("opens a link wherever a bot puts it", async () => {
  const { all, links } = await shown([
    "**[The report](https://a.example/report)** and [**bold inside**](https://b.example/)", "", "- See *[notes](https://c.example/wiki/Pune_(city))*", "",
    "| Site | Link |", "| --- | --- |", "| Docs | [open](https://d.example/) |", "", "<https://e.example/>, www.f.example and [by name][ref]", "", "[ref]: https://g.example/",
  ].join("\n"));
  expect(links).toEqual(["https://a.example/report", "https://b.example/", "https://c.example/wiki/Pune_(city)", "https://d.example/", "https://e.example/", "http://www.f.example/", "https://g.example/"]);
  expect(all).not.toMatch(/[*|]|\]\(|\[ref/);
});

it("opens only web links, and never shows raw HTML", async () => {
  const { all, links } = await shown("[one](javascript:alert(1)) [two](https://me:secret@a.example/) [three](intent://pay) [four](project:out/film.mp4)\n\n<script>alert(1)</script>\n\nIt cost <b>5</b>");
  expect(links).toEqual([]);
  expect(all).toBe("one two three fourIt cost 5");
});

it("keeps numbers, nested steps, ticks, tables and code as written", async () => {
  const { lines, scrolls } = await shown("## Plan\n\n3. Pack\n   - Shoes\n4. Go\n\n- [x] Paid\n- [ ] Booked\n\n| Place | Cost |\n| :-- | --: |\n| Lonavala | 2 * 5 |\n\n```sh\nls *.md\n```\n\nfile_name_here, ~~old~~ new\nnext line");
  expect(lines).toEqual(["Plan", "3.", "Pack", "•", "Shoes", "4.", "Go", "☑", "Paid", "☐", "Booked", "Place", "Cost", "Lonavala", "2 * 5", "ls *.md", "file_name_here, old new\nnext line"]);
  expect(scrolls).toBe(2);
});

it("shows a reply that is still being written", async () => {
  const reply = "**Done**: [the file](https://a.example/x)\n\n| a | b |\n| - | - |\n| `1` | 2 |\n\n```js\nlet x";
  for (let length = 0; length <= reply.length; length++) await shown(reply.slice(0, length));
});

it("cuts a reply only where each part reads the same alone", () => {
  expect(markdownParts("# A\n\nOne\ntwo\n\n- x\n\n- y\n\n  more\n\n1. z\n\nEnd")).toEqual(["# A\n", "One\ntwo\n\n- x\n\n- y\n\n  more\n\n1. z\n", "End"]);
  expect(markdownParts("````md\n```\n\nstill code\n````\n\nEnd")).toEqual(["````md\n```\n\nstill code\n````\n", "End"]);
  expect(markdownParts("[a][b]\n\n[b]: https://a.example/")).toHaveLength(1);
});
