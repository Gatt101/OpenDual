// What bots tell the owner by themselves: the banner over the app, the offer to start, and each bot's setting.
import type { CompanionClient } from "@opendual/companion-client";
import { draftNote, newsSince, senderOf } from "@opendual/conversation";
import { DEFAULT_COUNTERPART_ID, type Alert, type Inbox, type Proactive, type ProactiveOverview } from "@opendual/protocol";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { Avatar } from "./Avatar";
import { Button, Card, Field, ListRow, SegmentedControl } from "./components";
import type { Place } from "./news";
import { useRemote } from "./remote";
import { fonts, useTheme } from "./theme";

const LOOK_MS = 10_000;
const STAYS_MS = 10_000;
type Bot = NonNullable<Awaited<ReturnType<CompanionClient["counterparts"]>>>["counterparts"][number];

/** Shows the newest alert over any screen while the owner is in the app. The Inbox has them all. */
export function AlertBanner({ client, deviceId, viewing, busy, onOpen }: {
  client: CompanionClient; deviceId: string; viewing?: string;
  /** Set while something typed here is not saved: nothing slides over it, and the alert waits. */
  busy: RefObject<boolean>; onOpen: (place: Place) => void;
}) {
  const { tokens } = useTheme();
  const [inbox, setInbox] = useState<Inbox>();
  const [shown, setShown] = useState<{ alert: Alert; bot?: Bot }>();
  const before = useRef<Inbox>(undefined);
  useEffect(() => {
    let current = true;
    let asking = false;
    const look = async () => {
      if (asking || AppState.currentState !== "active") return;
      asking = true;
      try {
        const now = await client.call({ op: "inbox" });
        if (!current) return;
        setInbox(now);
        const [alert] = before.current ? newsSince(before.current, now).flatMap((item) => item.alert ?? []) : [];
        if (alert && busy.current) return; // asked again at the next look, from the same start
        before.current = now;
        if (!alert) return;
        const people = await client.counterparts().catch(() => undefined);
        if (current) setShown({ alert, bot: people?.counterparts.find(({ id }) => id === alert.counterpartId) });
      } catch {
        // The screens say when the computer can't be reached.
      } finally {
        asking = false;
      }
    };
    void look();
    const timer = setInterval(() => void look(), LOOK_MS);
    const state = AppState.addEventListener("change", (now) => { if (now === "active") void look(); });
    return () => { current = false; clearInterval(timer); state.remove(); };
  }, [client, busy]);
  const answer = useCallback((alertId: string, action: "seen" | "mute") => {
    void client.call({ op: "answerAlert", alertId, action }).catch(() => undefined); // still in the Inbox as new
    setShown(undefined);
  }, [client]);
  // Its chat is open, from here, the Inbox or a notification.
  const open = inbox?.alerts?.find((alert) => !alert.seen && alert.conversationId === viewing)?.id;
  useEffect(() => { if (open) answer(open, "seen"); }, [open, answer]);
  const alert = shown?.alert;
  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => setShown(undefined), STAYS_MS);
    return () => clearTimeout(timer);
  }, [alert]);
  if (!alert || alert.conversationId === viewing) return null;
  const small = (text: string, color: string = tokens.text2) => <Text numberOfLines={2} style={[styles.small, { color }]}>{text}</Text>;
  const note = draftNote(alert);
  return (
    <View accessibilityLiveRegion="polite" accessibilityRole="alert" style={[styles.banner, { backgroundColor: tokens.surface, borderColor: tokens.lineStrong }]}>
      <View style={styles.row}>
        {shown.bot && <Avatar profile={shown.bot} size={32} />}
        <View style={styles.grow}>
          {small(shown.bot?.name ?? "OpenDual")}
          <Text numberOfLines={4} style={[styles.title, { color: tokens.text }]}>{alert.text}</Text>
          {small(`From ${senderOf(alert.from)}`)}
          {note ? small(note, tokens.accentInk) : null}
        </View>
      </View>
      <View style={styles.actions}>
        <Button label="Open" style={styles.grow} onPress={() => {
          setShown(undefined); // opening its chat marks it seen
          onOpen({ deviceId, counterpartId: alert.counterpartId, conversationId: alert.conversationId, title: alert.text });
        }} />
        <Button label="Not important" variant="secondary" style={styles.grow} onPress={() => answer(alert.id, "mute")} />
      </View>
    </View>
  );
}

/** Asked once, when Gmail is connected and no bot was ever set to look at it. */
export function ProactiveOffer({ client, name }: { client: CompanionClient; name: string }) {
  const { tokens } = useTheme();
  const read = useCallback(() => client.call({ op: "proactive" }), [client]);
  const { value, problem, busy, act } = useRemote(read, "Could not save this.");
  if (!value?.offer) return null;
  return (
    <Card style={styles.offer}>
      <Text style={[styles.title, { color: tokens.text }]}>Want {name} to watch your email?</Text>
      <Text style={[styles.small, { color: tokens.text2 }]}>It tells you when something needs you, and drafts the reply. It never sends without asking.</Text>
      {problem ? <Text accessibilityRole="alert" style={[styles.small, { color: tokens.warn }]}>{problem}</Text> : null}
      <View style={styles.actions}>
        <Button label="Turn on" style={styles.grow} disabled={busy} onPress={() => void act(() => client.call({ op: "setProactive", counterpartId: DEFAULT_COUNTERPART_ID, level: "prepare" }), "Could not save this.")} />
        <Button label="Not now" variant="secondary" style={styles.grow} disabled={busy} onPress={() => void act(() => client.call({ op: "declineProactive" }), "Could not save this.")} />
      </View>
    </Card>
  );
}

const levels = [{ value: "off", label: "Off" }, { value: "tell", label: "Tell me" }, { value: "prepare", label: "Prepare" }] as const;
const about: Record<Proactive["level"], string> = {
  off: "Looks at your email only when you ask.",
  tell: "Tells you when a new email needs you.",
  prepare: "Tells you, and drafts the reply. It asks before it sends anything.",
};

/** What one bot does by itself about new email. Shows nothing on a computer from before this. */
export function ProactiveSetting({ client, id, name }: { client: CompanionClient; id: string; name: string }) {
  const { tokens } = useTheme();
  const read = useCallback((): Promise<ProactiveOverview> => client.call({ op: "proactive" }), [client]);
  const { value, problem, busy, act } = useRemote(read, "Could not save this.");
  const [matters, setMatters] = useState<string>();
  const mine = value?.bots.find(({ counterpartId }) => counterpartId === id);
  if (!mine) return null;
  const save = (change: { level?: Proactive["level"]; matters?: string; muted?: string[] }) => act(() => client.call({ op: "setProactive", counterpartId: id, ...change }), "Could not save this.");
  const text = matters ?? mine.matters;
  const words = (line: string, color: string = tokens.text2) => <Text style={[styles.small, { color }]}>{line}</Text>;
  return (
    <View style={styles.setting}>
      <Text accessibilityRole="header" style={[styles.heading, { color: tokens.text }]}>Proactive</Text>
      <SegmentedControl accessibilityLabel="Proactive" options={levels} value={mine.level} onChange={(level) => { if (level !== mine.level) void save({ level }); }} />
      {words(about[mine.level])}
      {!mine.ready && words(id === DEFAULT_COUNTERPART_ID ? "Connect Gmail first, in OpenDual on your computer." : `Connect Gmail and let ${name} use it, in OpenDual on your computer.`)}
      {mine.ready && mine.problem ? words(mine.problem, tokens.warn) : null}
      {problem ? words(problem, tokens.warn) : null}
      {mine.level !== "off" && <>
        <Field label="What matters to you?" multiline maxLength={1_000} value={text} onChangeText={setMatters} placeholder="Customers, my manager, anything with a deadline today. Not newsletters." />
        {text.trim() !== mine.matters && <Button label="Save what matters" disabled={busy} onPress={() => { void save({ matters: text.trim() }).then((done) => { if (done) setMatters(undefined); }); }} />}
        {mine.muted.length > 0 && <>
          {words("Never tells you about")}
          <Card>{mine.muted.map((sender) => <ListRow key={sender} title={sender} accessibilityLabel={`Tell me about ${sender} again`} right={words("Remove", tokens.accentInk)}
            onPress={() => { if (!busy) void save({ muted: mine.muted.filter((item) => item !== sender) }); }} />)}</Card>
        </>}
        {words("It looks every five minutes while OpenDual is running on your computer.")}
      </>}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { position: "absolute", top: 8, left: 12, right: 12, zIndex: 10, elevation: 8, padding: 12, gap: 10, borderWidth: 1, borderRadius: 14 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  grow: { flex: 1, minWidth: 0 },
  actions: { flexDirection: "row", gap: 8 },
  title: { fontSize: 16, lineHeight: 22, fontFamily: fonts.semiBold },
  small: { fontSize: 13, lineHeight: 19, fontFamily: fonts.sans },
  heading: { fontSize: 15, fontFamily: fonts.semiBold },
  setting: { gap: 8 },
  offer: { padding: 14, gap: 8 },
});
