// One bot: what it does, what it may use, and pausing, changing or archiving it. What it may use is only shown.
import type { CompanionClient } from "@opendual/companion-client";
import { appName, statusOf, usageText } from "@opendual/conversation";
import { DEFAULT_COUNTERPART_ID } from "@opendual/protocol";
import type { PhoneBot } from "@opendual/protocol/companion";
import { ChevronRight, Pencil } from "lucide-react-native";
import { useCallback, useState, type ReactNode } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Avatar } from "./Avatar";
import { BotForm } from "./BotForm";
import { BotHistory, BotMemory } from "./BotRecords";
import { Banner, BottomSheet, Button, Card, ErrorState, Header, ListRow, SkeletonRows, SwitchRow, useBack } from "./components";
import type { ConversationsData, OpenChat } from "./ConversationsScreen";
import { ProactiveSetting } from "./Proactive";
import { useRemote } from "./remote";
import { fonts, useTheme } from "./theme";

/** What it may use, a line each. */
function usesText(uses: NonNullable<PhoneBot["uses"]>): string[] {
  return [
    uses.files === "write" ? "Reads and saves files in the project folder" : uses.files === "read" && "Reads files in the project folder",
    uses.web && "Searches the web and opens pages", uses.browser && "Uses its own browser",
    ...uses.apps.map(({ app, access }) => `${appName(app)}${access === "read" ? ", reading only" : ""}`), ...uses.servers.map(appName),
  ].filter((line) => typeof line === "string");
}

export function BotScreen({ client, data, id, onOpen, onBack }: {
  client: CompanionClient; data: ConversationsData; id: string; onOpen: (chat: OpenChat) => void; onBack: () => void;
}) {
  const { tokens } = useTheme();
  const { people } = data;
  const read = useCallback(() => client.call({ op: "bot", counterpartId: id }), [client, id]);
  const { value: bot, problem, refreshing, busy, load, act } = useRemote(read, "Could not load this bot.");
  const [page, setPage] = useState<"edit" | "memory" | "history">();
  const [archiving, setArchiving] = useState(false);
  useBack(() => { if (page) setPage(undefined); else onBack(); });

  const isDefault = id === DEFAULT_COUNTERPART_ID;
  const status = statusOf(id, people.activity);
  const areas = people.dual?.areas ?? [];
  const area = areas.find((item) => item.id === bot?.areaId)?.name;
  async function change(changes: { paused?: boolean; status?: "archived" }) {
    if (!bot) return false;
    const done = await act(() => client.call({ op: "changeBot", counterpartId: id, revision: bot.revision, ...changes }), "Could not change this bot.");
    void data.load();
    return done;
  }
  const close = () => setPage(undefined);
  if (bot && page === "memory") return <BotMemory client={client} data={data} bot={bot} onBack={close} />;
  if (bot && page === "history") return <BotHistory client={client} data={data} bot={bot} onOpen={onOpen} onBack={close} />;
  if (bot && page === "edit") {
    return <BotForm client={client} bot={bot} areas={areas} working={status.tone !== "idle"} onCancel={close}
      onDone={() => { close(); void load(); void data.load(); }} onRefused={() => void load()} />;
  }

  const text = (words: string, dim = false) => <Text style={[styles.text, { color: dim ? tokens.text2 : tokens.text }]}>{words}</Text>;
  const section = (title: string, children: ReactNode) => (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={[styles.heading, { color: tokens.text }]}>{title}</Text>
      {children}
    </View>
  );
  const uses = bot?.uses && usesText(bot.uses);
  return (
    <View style={{ flex: 1, backgroundColor: tokens.bg }}>
      <Header title={bot?.name ?? "Bot"} onBack={onBack} actions={bot &&
        <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${bot.name}`} onPress={() => setPage("edit")} style={styles.edit}>
          <Pencil size={20} color={tokens.text} />
        </Pressable>} />
      {problem && bot ? <Banner tone="warn" text={problem} actionLabel="Retry" onAction={() => void load()} /> : null}
      {!bot ? problem ? <ErrorState message={problem} onRetry={() => void load()} /> : <SkeletonRows count={4} /> : (
        <ScrollView contentContainerStyle={styles.body} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load()} tintColor={tokens.accentInk} />}>
          <View style={styles.identity}>
            <Avatar profile={bot} size={64} state={status.tone} />
            <View style={styles.grow}>
              <Text style={[styles.name, { color: tokens.text }]}>{bot.name}</Text>
              {text(isDefault ? people.dual?.title ?? bot.role : bot.role, true)}
              {text(bot.paused ? "Paused" : status.text, true)}
            </View>
          </View>
          <Card>
            <ListRow title="Memory" subtitle="What it remembers" onPress={() => setPage("memory")} right={<ChevronRight size={18} color={tokens.text3} />} />
            <ListRow title="What it did" subtitle="Everything it saved, sent or changed" onPress={() => setPage("history")} right={<ChevronRight size={18} color={tokens.text3} />} />
          </Card>
          <ProactiveSetting client={client} id={id} name={bot.name} />
          {bot.responsibilities.length > 0 && section("Handles", bot.responsibilities.map((item) => <View key={item}>{text(`•  ${item}`)}</View>))}
          {bot.style ? section("Also knows", text(bot.style)) : null}
          {section("What it can use", <>
            {uses ? uses.length ? uses.map((line) => <View key={line}>{text(`•  ${line}`)}</View>) : text("Nothing yet beyond its chats and memory.")
              : text("Everything you connected to OpenDual, by your rules.")}
            {text("To change this, open OpenDual on your computer.", true)}
          </>)}
          {area ? section("Area", text(area)) : null}
          {section(`Last ${bot.usage.days} days`, text(usageText(bot.usage)))}
          <SwitchRow label={`Pause ${bot.name}`} value={bot.paused ?? false} disabled={busy} onValueChange={(paused) => void change({ paused })}
            subtitle={bot.paused ? "Paused. Nothing new starts." : "Stops current work, cancels waiting messages and holds automations."} />
          {!isDefault && <Button label={`Archive ${bot.name}`} variant="secondary" disabled={busy} onPress={() => setArchiving(true)} />}
        </ScrollView>
      )}
      <BottomSheet visible={archiving} title={`Archive ${bot?.name ?? "this bot"}?`} onClose={() => setArchiving(false)}>
        {text(status.tone === "idle" ? "Its automations and reminders pause. Its chats and memory are kept, and you can restore it from Add a bot."
          : "What it is working on stops now, and approvals it waits for are cancelled. Its automations and reminders pause. Its chats and memory are kept, and you can restore it from Add a bot.", true)}
        <Button label="Archive" loading={busy} onPress={() => { void change({ status: "archived" }).then((done) => { setArchiving(false); if (done) onBack(); }); }} />
        <Button label="Cancel" variant="secondary" onPress={() => setArchiving(false)} />
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  body: { padding: 16, gap: 20, paddingBottom: 32 },
  edit: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  identity: { flexDirection: "row", alignItems: "center", gap: 14 },
  name: { fontSize: 26, lineHeight: 32, fontFamily: fonts.display },
  section: { gap: 6 },
  heading: { fontSize: 15, fontFamily: fonts.semiBold },
  text: { fontSize: 14, lineHeight: 21, fontFamily: fonts.sans },
});
