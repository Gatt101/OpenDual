// What needs the owner, what is under way and what finished, across every bot.
import type { CompanionClient } from "@opendual/companion-client";
import { draftNote, endingText } from "@opendual/conversation";
import { DEFAULT_COUNTERPART_ID, type Inbox } from "@opendual/protocol";
import { ChevronRight } from "lucide-react-native";
import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Avatar } from "./Avatar";
import { Banner, Card, Header, Select, SkeletonRows } from "./components";
import { profileOf, type ConversationsData, type OpenChat } from "./ConversationsScreen";
import { ProactiveOffer } from "./Proactive";
import { useRemote } from "./remote";
import { fonts, useTheme } from "./theme";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const when = (at: number) => new Date(at).toDateString() === new Date().toDateString() ? time.format(at) : day.format(at);
type Chat = Pick<Inbox["active"][number], "counterpartId" | "conversationId" | "title">;

export function InboxScreen({ client, data, onOpen, onUnpair }: {
  client: CompanionClient; data: ConversationsData; onOpen: (chat: OpenChat) => void; onUnpair: () => Promise<void>;
}) {
  const { tokens } = useTheme();
  const { people, problem, offline } = data;
  const read = useCallback(() => client.call({ op: "inbox" }), [client]);
  const inbox = useRemote(read, "Could not load recent work.", 15_000);
  const [who, setWho] = useState("");
  const mine = <T extends { counterpartId: string }>(items: T[]) => who ? items.filter((item) => item.counterpartId === who) : items;
  // What is going on now comes with the bots themselves, read more often, so an approval shows here as soon as it does elsewhere.
  const waiting = mine(data.waiting);
  const working = mine(people.activity.filter(({ state }) => state === "working"));
  const alerts = mine(inbox.value?.alerts ?? []);
  const told = new Set(alerts.map(({ runId }) => runId));
  const recent = mine(inbox.value?.recent ?? []).filter(({ runId }) => !told.has(runId));
  const unpaired = problem?.unpaired ?? false;
  const trouble = problem?.text ?? (offline ? `Couldn’t refresh. ${offline}` : inbox.problem);
  const reload = () => { void data.load(); void inbox.load(); };

  const row = (key: string, { counterpartId, conversationId, title }: Chat, note: string, tone: string) => {
    const counterpart = profileOf(people, counterpartId);
    const name = counterpart?.name ?? "Archived bot";
    return (
      <Pressable key={key} accessibilityRole="button" accessibilityLabel={`${name}, ${title}. ${note}`} accessibilityState={{ disabled: !counterpart }} disabled={!counterpart}
        onPress={() => { if (counterpart) onOpen({ conversation: { id: conversationId, title }, counterpart }); }}
        style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}>
        {counterpart && <Avatar profile={counterpart} size={32} />}
        <View style={styles.grow}>
          <Text numberOfLines={2} style={[styles.title, { color: tokens.text }]}>{title}</Text>
          <Text style={[styles.small, { color: tokens.text2 }]}>{name}</Text>
          <Text style={[styles.small, { color: tone }]}>{note}</Text>
        </View>
        {counterpart && <ChevronRight size={18} color={tokens.text3} />}
      </Pressable>
    );
  };
  const section = (title: string, rows: ReturnType<typeof row>[], empty: string) => (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[styles.heading, { color: tokens.text }]}>{title}</Text>
      {rows.length ? <Card style={styles.card}>{rows}</Card> : <Text style={[styles.small, { color: tokens.text2 }]}>{empty}</Text>}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: tokens.bg }}>
      <Header title="Inbox" />
      {trouble ? <Banner tone="warn" text={trouble} actionLabel={unpaired ? "Pair again" : "Retry"} onAction={unpaired ? () => void onUnpair() : reload} /> : null}
      <ScrollView contentContainerStyle={styles.list} refreshControl={<RefreshControl refreshing={inbox.refreshing} onRefresh={reload} tintColor={tokens.accentInk} />}>
        {people.counterparts.length > 1 && <Select label="Show work from" value={who} onChange={setWho}
          options={[{ value: "", label: "Everyone" }, ...people.counterparts.map(({ id, name, role }) => ({ value: id, label: name, detail: role }))]} />}
        <ProactiveOffer client={client} name={profileOf(people, DEFAULT_COUNTERPART_ID)?.name ?? "your Dual"} />
        {section("Waiting for you", waiting.map((item) => row(item.conversationId, item, "Needs approval", tokens.warn)), "Nothing waiting.")}
        {alerts.length > 0 && section("For you", alerts.map((alert) => row(alert.id, { ...alert, title: alert.text },
          [draftNote(alert), when(alert.at)].filter(Boolean).join(" · "), alert.seen ? tokens.text2 : tokens.accentInk)), "")}
        {working.length > 0 && section("In progress", working.map((item) => row(item.conversationId, item, "Working", tokens.accentInk)), "")}
        {inbox.value ? section("Recent work", recent.map((item) => row(item.runId, item, `${endingText(item.outcome)} · ${when(item.finishedAt)}`,
          item.outcome === "done" || item.outcome === "stopped" ? tokens.text2 : tokens.warn)), "Nothing finished yet.")
          : !inbox.problem && <SkeletonRows count={3} />}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 20, paddingBottom: 28 },
  section: { gap: 8 },
  heading: { fontSize: 15, fontFamily: fonts.semiBold },
  card: { paddingVertical: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingVertical: 6 },
  grow: { flex: 1, minWidth: 0 },
  title: { fontSize: 16, lineHeight: 22, fontFamily: fonts.semiBold },
  small: { fontSize: 13, lineHeight: 19, fontFamily: fonts.sans },
});
