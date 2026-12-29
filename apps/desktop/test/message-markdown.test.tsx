import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageMarkdown } from "../src/renderer/message-markdown.tsx";
import { projectFile, webLink } from "@opendual/protocol/web-link";

describe("assistant reply formatting", () => {
  it("renders the structured Markdown used in saved and streaming replies", () => {
    const text = "## What I can do\n\n- **Code** with `pnpm`\n- **Research** with [sources](https://example.com/)\n\n"
      + "```ts\nconst count = 2;\n```\n\n| Task | Status |\n| --- | --- |\n| Tests | Done |";
    const markup = renderToStaticMarkup(<MessageMarkdown text={text} openLink={() => {}} />);
    expect(markup).toContain("<h2>What I can do</h2>");
    expect(markup).toContain("<ul>");
    expect(markup).toContain("<li><strong>Code</strong> with <code>pnpm</code></li>");
    expect(markup).toContain('<a href="https://example.com/">sources</a>');
    expect(markup).toContain('<pre><code class="language-ts">const count = 2;');
    expect(markup).toContain('<div class="markdown-table"><table>');
  });

  it("renders plain labels for images and blocked links without embedding external content", () => {
    const text = "<script>alert(1)</script>\n\n![A chart](https://example.com/image.png)\n\n[Open file](file:///secret)\n\n[Unsafe](javascript:alert%281%29)";
    const markup = renderToStaticMarkup(<MessageMarkdown text={text} openLink={() => {}} />);
    expect(markup).toContain("A chart");
    expect(markup).toContain("Open file");
    expect(markup).toContain("Unsafe");
    expect(markup).not.toMatch(/<script|<img|href=/);
  });
});

it("keeps a link to a finished file, and reads its path", () => {
  const markup = renderToStaticMarkup(<MessageMarkdown text="[film](project:out/my%20film.mp4) [bad](project:)" openLink={() => {}} />);
  expect(markup).toContain('<a href="project:out/my%20film.mp4">film</a>');
  expect(markup.match(/href=/g)).toHaveLength(1);
  expect(projectFile("project:/out/my%20film.mp4")).toBe("out/my film.mp4");
  for (const link of ["project:", "project:%00", "https://example.com/a.mp4", undefined]) expect(projectFile(link)).toBeUndefined();
});

it("validates external URLs at the desktop boundary", () => {
  expect(webLink("https://example.com/reference")).toBe("https://example.com/reference");
  expect(webLink("http://localhost:8080/")).toBe("http://localhost:8080/");
  for (const url of ["//example.com", "javascript:alert(1)", "data:text/html,example", "file:///test", "https://a:b@example.com", "https://exa\nmple.com", "https://example.com\\encoded", null]) {
    expect(webLink(url)).toBeUndefined();
  }
});
