import { Linking, Text, View } from "react-native";
import type { ReactNode } from "react";
import { fonts, useTheme } from "./theme";

const linkPattern = /\[([^\]]+)\]\((https?:[^)\s]+)\)|(https?:\/\/[^\s<]+)/g;

/** Render one run of inline markdown: links, bold, italic and code. Raw HTML is shown as text, never rendered. */
export function InlineText({ text, baseStyle }: { text: string; baseStyle?: object }) {
  const { tokens } = useTheme();
  const parts: ReactNode[] = [];
  let rest = text;
  let key = 0;
  while (rest) {
    const link = linkPattern.exec(rest);
    linkPattern.lastIndex = 0;
    const codeAt = rest.indexOf("`");
    const boldAt = rest.indexOf("**");
    const italicAt = rest.indexOf("*");
    const candidates = [
      link ? { at: link.index, kind: "link" as const, match: link } : undefined,
      codeAt >= 0 ? { at: codeAt, kind: "code" as const } : undefined,
      boldAt >= 0 ? { at: boldAt, kind: "bold" as const } : undefined,
      italicAt >= 0 && italicAt !== boldAt ? { at: italicAt, kind: "italic" as const } : undefined,
    ].filter((item) => item !== undefined).sort((a, b) => a.at - b.at);
    const next = candidates[0];
    if (!next) { parts.push(rest); break; }
    if (next.at > 0) parts.push(rest.slice(0, next.at));
    rest = rest.slice(next.at);
    if (next.kind === "link" && next.match) {
      const label = next.match[1] ?? next.match[0]!.replace(/[.,;:!?]+$/, "");
      const url = next.match[2] ?? next.match[0]!.replace(/[.,;:!?]+$/, "");
      const trailing = next.match[2] ? "" : (next.match[0]!.match(/[.,;:!?]+$/)?.[0] ?? "");
      parts.push(
        // Text, not a Pressable: Android lays out a box inside text on its own, and a long address then covers the lines around it.
        <Text key={key++} accessibilityRole="link" onPress={() => void Linking.openURL(url).catch(() => undefined)}
          style={{ color: tokens.accentInk, textDecorationLine: "underline", fontFamily: fonts.semiBold }}>{label}</Text>,
      );
      if (trailing) parts.push(trailing);
      rest = rest.slice(next.match[0].length);
    } else if (next.kind === "code") {
      const end = rest.indexOf("`", 1);
      if (end < 0) { parts.push(rest); break; }
      parts.push(
        <Text key={key++} style={{ fontFamily: fonts.mono, backgroundColor: tokens.code, color: tokens.text }}>{rest.slice(1, end)}</Text>,
      );
      rest = rest.slice(end + 1);
    } else if (next.kind === "bold") {
      const end = rest.indexOf("**", 2);
      if (end < 0) { parts.push(rest); break; }
      parts.push(
        <Text key={key++} style={{ fontFamily: fonts.bold, color: tokens.text }}>{rest.slice(2, end)}</Text>,
      );
      rest = rest.slice(end + 2);
    } else {
      const end = rest.indexOf("*", 1);
      if (end < 0) { parts.push(rest); break; }
      parts.push(
        <Text key={key++} style={{ fontStyle: "italic", color: tokens.text }}>{rest.slice(1, end)}</Text>,
      );
      rest = rest.slice(end + 1);
    }
  }
  return <Text style={[{ color: tokens.text, fontFamily: fonts.sans, fontSize: 16, lineHeight: 23 }, baseStyle]}>{parts}</Text>;
}

/** A deliberately small, safe markdown renderer for assistant messages. */
export function Markdown({ text }: { text: string }) {
  const { tokens } = useTheme();
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let paragraph: string[] = [];
  let list: string[] = [];
  let key = 0;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push(<InlineText key={key++} text={paragraph.join(" ")} />);
    paragraph = [];
  };
  const flushList = () => {
    if (!list.length) return;
    blocks.push(
      <View key={key++} style={{ gap: 4 }}>
        {list.map((item, index) => (
          <View key={index} style={{ flexDirection: "row", gap: 8, paddingLeft: 4 }}>
            <Text style={{ color: tokens.accentInk, fontFamily: fonts.bold, fontSize: 16, lineHeight: 23 }}>•</Text>
            <View style={{ flex: 1 }}><InlineText text={item} /></View>
          </View>
        ))}
      </View>,
    );
    list = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      flushParagraph(); flushList();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) { body.push(lines[i]!); i++; }
      blocks.push(
        <View key={key++} style={{ backgroundColor: tokens.code, borderWidth: 1, borderColor: tokens.line, borderRadius: 8, padding: 10 }}>
          <Text style={{ fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, color: tokens.text }}>{body.join("\n")}</Text>
        </View>,
      );
      continue;
    }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushParagraph(); flushList();
      const size = heading[1]!.length <= 1 ? 22 : heading[1]!.length === 2 ? 19 : 17;
      blocks.push(
        <View key={key++} style={{ marginTop: 4 }}>
          <InlineText text={heading[2]!} baseStyle={{ fontSize: size, lineHeight: size + 6, fontFamily: fonts.semiBold }} />
        </View>,
      );
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.+)$/) ?? line.match(/^\s*\d+\.\s+(.+)$/);
    if (bullet) { flushParagraph(); list.push(bullet[1]!); continue; }
    flushList();
    paragraph.push(line.trim());
  }
  flushParagraph(); flushList();
  if (!blocks.length) return <Text style={{ color: tokens.text, fontFamily: fonts.sans, fontSize: 16, lineHeight: 23 }}>{text}</Text>;
  return <View style={{ gap: 8 }}>{blocks}</View>;
}
