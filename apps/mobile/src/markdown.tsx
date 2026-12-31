import { memo, useMemo, type ReactNode } from "react";
import { Linking, ScrollView, Text, View, type TextStyle } from "react-native";
import type { Definition, List, Nodes, Root, RootContent, Table } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { webLink } from "@opendual/protocol/web-link";
import { fonts, useTheme, type ThemeTokens } from "./theme";

const body = { fontFamily: fonts.sans, fontSize: 16, lineHeight: 23 };
const headingSizes = [22, 19, 17];

/** A bot's words, read by the parser the desktop uses and under its rules: only web links open, and raw HTML never shows. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return <View style={{ gap: 10 }}>{markdownParts(text).map((part, key) => <Part key={key} text={part} />)}</View>;
});

const Part = memo(function Part({ text }: { text: string }) {
  const { tokens } = useTheme();
  const root = useMemo(() => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }), [text]);
  return <>{blocks(root.children, { tokens, root, color: tokens.text })}</>;
});

/** Named links and some HTML reach across blank lines. */
const reachesAcross = /^ {0,3}(?:\[[^\]]+\]:|<(?:script|pre|style|textarea|[!?]))/im;

/**
 * A reply in parts that read the same alone, cut at blank lines outside lists and code. Reading a long reply takes a
 * phone a while, and one being written changes many times a second: only its last part is read again.
 */
export function markdownParts(text: string): string[] {
  if (reachesAcross.test(text)) return [text];
  const parts: string[][] = [[]];
  let fence = "", afterBlank = false;
  for (const line of text.split("\n")) {
    if (afterBlank && !fence && /^(?!\s|[-*+](?:\s|$)|\d+[.)](?:\s|$))./.test(line)) parts.push([]);
    parts.at(-1)!.push(line);
    const mark = /^\s*(`{3,}|~{3,})(.*)/.exec(line);
    if (mark && !fence) fence = mark[1]!;
    else if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = "";
    afterBlank = !line.trim();
  }
  return parts.map((lines) => lines.join("\n"));
}

interface Look { tokens: ThemeTokens; root: Root; color: string }

const childrenOf = (node: Nodes): Nodes[] => "children" in node ? node.children : [];
const plain = (node: Nodes): string => "value" in node ? node.value : childrenOf(node).map(plain).join("");

/** Everything inside a line stays Text: Android lays out a box inside text on its own, over the lines around it. */
function inline(nodes: readonly Nodes[], look: Look): ReactNode[] {
  const { tokens } = look;
  return nodes.map((node, key) => {
    const styled = (style: TextStyle) => <Text key={key} style={style}>{inline(childrenOf(node), look)}</Text>;
    switch (node.type) {
      case "text": return node.value;
      case "break": return "\n";
      case "html": return null;
      case "strong": return styled({ fontFamily: fonts.bold });
      case "emphasis": return styled({ fontStyle: "italic" });
      case "delete": return styled({ textDecorationLine: "line-through" });
      case "inlineCode": return <Text key={key} style={{ fontFamily: fonts.mono, backgroundColor: tokens.code }}>{node.value}</Text>;
      case "image": case "imageReference": return node.alt;
      case "footnoteReference": return `[${node.label ?? node.identifier}]`;
      case "link": case "linkReference": {
        const url = webLink(node.type === "link" ? node.url
          : look.root.children.find((other): other is Definition => other.type === "definition" && other.identifier === node.identifier)?.url);
        if (!url) return styled({});
        return <Text key={key} accessibilityRole="link" onPress={() => void Linking.openURL(url).catch(() => undefined)}
          style={{ color: tokens.accentInk, textDecorationLine: "underline", fontFamily: fonts.semiBold }}>{inline(node.children, look)}</Text>;
      }
      default: return styled({});
    }
  });
}

function blocks(nodes: readonly RootContent[], look: Look): ReactNode[] {
  const { tokens, color } = look;
  return nodes.map((node, key) => {
    switch (node.type) {
      case "definition": case "html": return null;
      case "heading": {
        const fontSize = headingSizes[node.depth - 1] ?? 16;
        return <Text key={key} accessibilityRole="header" style={{ color, fontFamily: fonts.semiBold, fontSize, lineHeight: fontSize + 7, marginTop: 6 }}>{inline(node.children, look)}</Text>;
      }
      case "list": return <ListBlock key={key} list={node} look={look} />;
      case "code": return (
        <ScrollView key={key} horizontal style={{ flexGrow: 0, backgroundColor: tokens.code, borderWidth: 1, borderColor: tokens.line, borderRadius: 8 }} contentContainerStyle={{ padding: 10 }}>
          <Text style={{ fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, color }}>{node.value}</Text>
        </ScrollView>
      );
      case "blockquote": return (
        <View key={key} style={{ gap: 8, borderLeftWidth: 2, borderColor: tokens.lineStrong, paddingLeft: 12 }}>{blocks(node.children, { ...look, color: tokens.text2 })}</View>
      );
      case "thematicBreak": return <View key={key} style={{ height: 1, backgroundColor: tokens.line, marginVertical: 4 }} />;
      case "table": return <TableBlock key={key} table={node} look={look} />;
      case "footnoteDefinition": return (
        <View key={key} style={{ flexDirection: "row", gap: 8 }}>
          <Text style={{ ...body, color: tokens.text3 }}>{`[${node.label ?? node.identifier}]`}</Text>
          <View style={{ flex: 1, gap: 8 }}>{blocks(node.children, look)}</View>
        </View>
      );
      default: return <Text key={key} style={{ ...body, color }}>{inline(childrenOf(node), look)}</Text>;
    }
  });
}

function ListBlock({ list, look }: { list: List; look: Look }) {
  return (
    <View style={{ gap: 4 }}>
      {list.children.map((item, index) => (
        <View key={index} style={{ flexDirection: "row", gap: 8, paddingLeft: 4 }}>
          <Text style={{ ...body, color: look.tokens.text3 }}>
            {typeof item.checked === "boolean" ? item.checked ? "☑" : "☐" : list.ordered ? `${(list.start ?? 1) + index}.` : "•"}
          </Text>
          <View style={{ flex: 1, gap: 4 }}>{blocks(item.children, look)}</View>
        </View>
      ))}
    </View>
  );
}

/** A table keeps its columns and slides sideways when they are wider than the phone. */
function TableBlock({ table, look }: { table: Table; look: Look }) {
  const { tokens, color } = look;
  // ponytail: a column's width is guessed from its longest text, measure the cells if columns look wrong on a phone
  const widths = (table.children[0]?.children ?? []).map((_, column) =>
    Math.min(220, Math.max(64, 24 + 8 * Math.max(...table.children.map((row) => row.children[column] ? plain(row.children[column]).length : 0)))));
  return (
    <ScrollView horizontal style={{ flexGrow: 0, borderWidth: 1, borderColor: tokens.line, borderRadius: 8 }}>
      <View>
        {table.children.map((row, index) => (
          <View key={index} style={{ flexDirection: "row", ...(index ? { borderTopWidth: 1, borderColor: tokens.line } : { backgroundColor: tokens.code }) }}>
            {widths.map((width, column) => (
              <Text key={column} style={{ width, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, lineHeight: 20, textAlign: table.align?.[column] ?? "left",
                fontFamily: index ? fonts.sans : fonts.medium, color: index ? color : tokens.text2 }}>{inline(row.children[column]?.children ?? [], look)}</Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}
