import TestRenderer, { act } from "react-test-renderer";
import { expect, it } from "vitest";
import { opened } from "./screens.tsx";
import { Markdown } from "../src/markdown";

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
