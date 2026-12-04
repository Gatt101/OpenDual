import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { webLink } from "../shared/web-link.ts";

export const MessageMarkdown = memo(function MessageMarkdown({ text, openLink }: { text: string; openLink: (url: string) => void }) {
  return <div className="message-markdown">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} urlTransform={(url) => webLink(url) ?? ""}
      components={{
        a: ({ children, href, title }) => href ? (
          <a href={href} title={title} onClick={(event) => {
            event.preventDefault();
            openLink(href);
          }}>{children}</a>
        ) : <>{children}</>,
        img: ({ alt }) => alt ? <span>{alt}</span> : null,
        table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
      }}>{text}</Markdown>
  </div>;
});
