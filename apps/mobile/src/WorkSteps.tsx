// What a bot is doing in one request, inside the chat: a moving "Thinking" or "Working", and its steps, as on the desktop.
import { groupSteps, stepsSummary, workSteps } from "@opendual/conversation";
import type { StreamEvent } from "@opendual/protocol";
import { ChevronDown, ChevronUp, CircleAlert, CircleCheck, CircleDashed, ShieldQuestion } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable, Text, View } from "react-native";
import { fonts, useTheme } from "./theme";

/** A word with light passing over it, letter by letter. It stands still for an owner who turned animations off. */
export function Shimmer({ text }: { text: string }) {
  const { tokens } = useTheme();
  const at = useRef(new Animated.Value(-0.3)).current;
  const [still, setStill] = useState(false);
  useEffect(() => {
    let current = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => { if (current) setStill(reduced); }).catch(() => undefined);
    return () => { current = false; };
  }, []);
  useEffect(() => {
    if (still) return;
    const moving = Animated.loop(Animated.timing(at, { toValue: 1.3, duration: 1600, easing: Easing.linear, useNativeDriver: true }));
    moving.start();
    return () => moving.stop();
  }, [at, still]);
  const style = { color: tokens.text, fontSize: 14, lineHeight: 20, fontFamily: fonts.medium };
  if (still) return <Text style={style}>{text}</Text>;
  const letters = [...text];
  return (
    <View accessible accessibilityLabel={text} style={{ flexDirection: "row" }}>
      {letters.map((letter, index) => {
        const middle = index / letters.length;
        return <Animated.Text key={index} style={[style, { opacity: at.interpolate({ inputRange: [middle - 0.3, middle, middle + 0.3], outputRange: [0.4, 1, 0.4], extrapolate: "clamp" }) }]}>{letter}</Animated.Text>;
      })}
    </View>
  );
}

const icons = { running: CircleDashed, done: CircleCheck, failed: CircleAlert, asking: ShieldQuestion, declined: CircleAlert };

export function WorkSteps({ events, runId, live, waiting, replying, notes }: {
  events: readonly StreamEvent[]; runId: string; live: boolean;
  /** It asked the owner something and stands still until the answer. */
  waiting: boolean;
  /** Its answer is already being written on screen. */
  replying: boolean;
  /** What it wrote between its steps, once the reply shows only the answer. */
  notes?: ReactNode;
}) {
  const { tokens } = useTheme();
  const [open, setOpen] = useState(false);
  const steps = workSteps(events, runId, waiting);
  const small = { color: tokens.text2, fontSize: 13, lineHeight: 19, fontFamily: fonts.sans };
  if (!steps.length) return live && !waiting && !replying ? <View style={{ minHeight: 32, justifyContent: "center" }}><Shimmer text="Thinking" /></View> : null;
  const Chevron = open ? ChevronUp : ChevronDown;
  const current = steps.findLast(({ state }) => state === "running");
  const summary = stepsSummary(steps);
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${live ? waiting ? "Waiting for you" : "Working" : "Worked through"} ${summary}`} onPress={() => setOpen(!open)}
        style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 6 }}>
        {live && !waiting ? <Shimmer text="Working" /> : <CircleCheck size={15} color={tokens.text3} />}
        <Text numberOfLines={1} style={[small, { flexShrink: 1 }]}>{summary}</Text>
        <Chevron size={15} color={tokens.text3} />
      </Pressable>
      {/* Folded, it still says what is happening right now. */}
      {live && !open && current ? <Text numberOfLines={1} style={[small, { paddingBottom: 4 }]}>{current.label}</Text> : null}
      {open && <View style={{ gap: 10, paddingBottom: 8, paddingLeft: 2 }}>
        {notes}
        {groupSteps(steps).map((step) => {
          const Icon = icons[step.state];
          return <View key={step.id} style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ paddingTop: 2 }}><Icon size={15} color={step.state === "done" || step.state === "running" ? tokens.text3 : tokens.warn} /></View>
            <Text style={[small, { flex: 1 }]}>{step.count > 1 ? `${step.label}, ${step.count} times` : step.label}{step.detail ? ` · ${step.detail}` : ""}</Text>
          </View>;
        })}
      </View>}
    </View>
  );
}
