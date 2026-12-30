// Mounts the phone's real screens in Node: React Native's parts become plain elements, and everything else, down to
// the host and the companion, is the real thing. It finds broken screens and calls; it says nothing about layout.
import { webcrypto } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCompanion } from "@opendual/companion";
import { companionClient } from "@opendual/companion-client";
import { scriptedProvider } from "@opendual/core/providers/scripted";
import { startHost } from "@opendual/host";
import { readToken } from "@opendual/host/config";
import { hostClient } from "@opendual/host-client";
import { parsePairingLink } from "@opendual/secure-channel";
import type { ReactElement, ReactNode } from "react";
import TestRenderer, { act, type ReactTestInstance } from "react-test-renderer";
import { afterEach, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Any icon or shape by any name, drawn as nothing. */
const drawings = vi.hoisted(() => () => new Proxy({}, { has: () => true, get: (_, name) => name === "then" ? undefined : () => null }));
const backs = vi.hoisted((): Array<() => boolean> => []);
const opened = vi.hoisted((): string[] => []);
const returns = vi.hoisted(() => new Set<(state: string) => void>());
vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  const part = (name: string) => (props: Record<string, unknown>) => createElement(name, props, props.children as ReactNode);
  const FlatList = ({ data, renderItem, ListHeaderComponent, ListEmptyComponent }: {
    data: unknown[]; renderItem: (row: { item: unknown; index: number }) => ReactNode; ListHeaderComponent?: ReactNode; ListEmptyComponent?: ReactNode;
  }) => createElement("FlatList", null, ListHeaderComponent, data.length ? data.map((item, index) => createElement("Item", { key: index }, renderItem({ item, index }))) : ListEmptyComponent);
  // Nothing moves here, so an animation is only ever its first picture.
  const Animated = { Value: class { interpolate() { return 1; } setValue() {} }, Text: part("Text"), View: part("View"), timing: () => ({}), loop: () => ({ start: () => undefined, stop: () => undefined }) };
  return {
    Animated, Easing: { linear: undefined }, AccessibilityInfo: { isReduceMotionEnabled: async () => false, addEventListener: () => ({ remove: () => undefined }) },
    ...Object.fromEntries(["View", "Text", "TextInput", "Pressable", "ScrollView", "Switch", "Image", "ActivityIndicator", "RefreshControl", "KeyboardAvoidingView"].map((name) => [name, part(name)])),
    FlatList, Modal: ({ visible, children }: { visible?: boolean; children?: ReactNode }) => visible ? createElement("Modal", null, children) : null,
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 }, Platform: { OS: "android" }, useColorScheme: () => "light",
    AppState: { currentState: "active", addEventListener: (_: string, changed: (state: string) => void) => { returns.add(changed); return { remove: () => void returns.delete(changed) }; } },
    Linking: { openURL: async (url: string) => { opened.push(url); }, getInitialURL: async () => null, addEventListener: () => ({ remove: () => undefined }) },
    BackHandler: { addEventListener: (_: string, back: () => boolean) => { backs.push(back); return { remove: () => void backs.splice(backs.indexOf(back), 1) }; } },
  };
});
vi.mock("react-native-svg", () => drawings());
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("lucide-react-native", () => drawings());
vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("expo-crypto", () => ({ randomUUID: () => webcrypto.randomUUID() }));
vi.mock("../src/attachments", () => ({ attachmentRefusal: () => undefined, attachmentsChars: () => 0 }));

/** The pages the phone opened in its browser. */
export { opened };

const cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

/** A computer with OpenDual on it and a phone paired with it. `host` is what the desktop would use. */
export async function computer(script: Parameters<typeof scriptedProvider>[0] = [], options: { tools?: [] } = { tools: [] }) {
  const [hostDir, dataDir] = await Promise.all(["opendual-screens-host-", "opendual-screens-"].map((name) => mkdtemp(join(tmpdir(), name))));
  cleanup.push(() => Promise.all([hostDir!, dataDir!].map((path) => rm(path, { recursive: true, force: true }))));
  const running = await startHost({ dataDir: hostDir!, port: 0, provider: scriptedProvider(script), browser: false, ...options });
  cleanup.push(() => running.close());
  const host = hostClient(Number(new URL(running.url).port), readToken(hostDir!));
  const companion = await startCompanion({ dataDir: dataDir!, port: 0, bind: "127.0.0.1", urls: (port) => [`http://127.0.0.1:${port}`], host: async () => host });
  cleanup.push(() => companion.close());
  const client = companionClient({ pairing: parsePairingLink(companion.pair().link), random: (bytes) => webcrypto.getRandomValues(new Uint8Array(bytes)) });
  await client.call({ op: "pair", name: "Test phone" });
  return { host, client };
}

const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

/** A mounted screen: what it says, and what its owner can press, type and switch, found by the words TalkBack reads. */
export async function mount(element: ReactElement) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(element); });
  cleanup.push(() => act(async () => tree.unmount()));
  const words = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(words).join(node.type === "Text" ? "" : "\n");
  const text = () => words(tree.root);
  const labelled = (type: string, label: string | RegExp) => tree.root.findAll((node) => node.type === type && !node.props.disabled
    && (typeof label === "string" ? node.props.accessibilityLabel === label : label.test(String(node.props.accessibilityLabel))));
  async function find(type: string, label: string | RegExp) {
    for (let tries = 0; tries < 100; tries++) {
      const [found] = labelled(type, label);
      if (found) return found;
      await wait(30);
    }
    throw new Error(`No ${type} called ${String(label)} on a screen that says:\n${text()}`);
  }
  return {
    text,
    async sees(expected: string | RegExp) {
      for (let tries = 0; tries < 200; tries++) {
        if (typeof expected === "string" ? text().includes(expected) : expected.test(text())) return;
        await wait(30);
      }
      throw new Error(`Never saw ${String(expected)}. The screen says:\n${text()}`);
    },
    press: async (label: string | RegExp) => { const { props } = await find("Pressable", label); await act(async () => { props.onPress(); }); },
    type: async (label: string, value: string) => { const { props } = await find("TextInput", label); await act(async () => { props.onChangeText(value); }); },
    toggle: async (label: string, on: boolean) => { const { props } = await find("Switch", label); await act(async () => { props.onValueChange(on); }); },
    /** The owner comes back from another app. */
    comeBack: async () => { await act(async () => { for (const changed of returns) changed("active"); }); },
    back: async () => { await act(async () => { for (const handler of [...backs].reverse()) if (handler()) break; }); },
  };
}
