import type { CompanionClient } from "@opendual/companion-client";
import { CompanionError } from "@opendual/companion-client";
import { dualGroups, mergeConversations, statusOf } from "@opendual/conversation";
import { DEFAULT_COUNTERPART_ID, type Attachment, type Conversation } from "@opendual/protocol";
import type { CompanionCounterparts, PhoneCounterpart } from "@opendual/protocol/companion";
import { ChevronRight, Gauge, MessageSquarePlus, Plus, Search, X } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Avatar } from "./Avatar";
import { Banner, EmptyState, ErrorState, Header, SkeletonRows } from "./components";
import { fonts, useTheme } from "./theme";

const REFRESH_MS = 5000;

/** Who a desktop from before counterparts has: the default Dual alone. */
export const solo: CompanionCounterparts = {
  counterparts: [{ id: DEFAULT_COUNTERPART_ID, name: "OpenDual", role: "Your assistant", templateId: "personal", color: undefined, avatar: undefined }],
  activity: [],
};

export interface OpenChat {
  conversation: Pick<Conversation, "id" | "title">;
  counterpart: PhoneCounterpart;
  /** A message to start with. */
  draft?: string;
  attachments?: Attachment[];
  /** The chat it was opened from, which Back returns to. */
  from?: OpenChat;
}

export function profileOf(people: CompanionCounterparts, id: string): PhoneCounterpart | undefined {
  return people.counterparts.find((item) => item.id === id);
}

export interface ConversationsData {
  people: CompanionCounterparts;
  who: string;
  setWho: (id: string) => void;
  items: Conversation[];
  loading: boolean;
  problem: { text: string; unpaired: boolean } | undefined;
  offline: string;
  waiting: CompanionCounterparts["activity"];
  workingIds: Set<string>;
  load: () => Promise<void>;
}

/** Counterparts, their activity and the selected Dual's chats. Kept by the app so Chats and Inbox share one fetch. */
export function useConversationsData(client: CompanionClient): ConversationsData {
  const [people, setPeople] = useState(solo);
  const [who, setWho] = useState<string>(DEFAULT_COUNTERPART_ID);
  const [chats, setChats] = useState<{ who: string; items: Conversation[] }>();
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<{ text: string; unpaired: boolean }>();
  const [offline, setOffline] = useState("");
  const asked = useRef(0);

  const fail = useCallback((error: unknown, fallback: string) => {
    setProblem({ text: error instanceof Error ? error.message : fallback, unpaired: error instanceof CompanionError && error.status === 401 });
  }, []);

  const load = useCallback(async () => {
    const mine = ++asked.current; // a slow answer for the last counterpart must not replace this one's chats
    setLoading(true);
    try {
      const list = await client.counterparts() ?? solo;
      if (mine !== asked.current) return;
      setPeople(list);
      if (!list.counterparts.some(({ id }) => id === who)) {
        setWho(DEFAULT_COUNTERPART_ID); // archived on the computer; this loads again for the default Dual
        return;
      }
      const items = await client.call({ op: "conversations", ...(who !== DEFAULT_COUNTERPART_ID && { counterpartId: who }) });
      if (mine !== asked.current) return;
      setChats({ who, items: mergeConversations([], items) });
      setProblem(undefined);
      setOffline("");
    } catch (error) {
      if (mine === asked.current) fail(error, "Could not load your chats.");
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, [client, who, fail]);
  useEffect(() => { void load(); }, [load]);

  // What needs the owner can come up while the app is open. One request at a time, and only while the app is in front.
  const unpaired = problem?.unpaired ?? false;
  useEffect(() => {
    if (unpaired) return;
    let timer: ReturnType<typeof setTimeout>;
    let alive = true;
    const next = () => {
      timer = setTimeout(() => {
        if (AppState.currentState !== "active") return next();
        void client.counterparts().then((list) => {
          if (!alive || !list) return; // an older desktop has nothing to ask for again
          setPeople(list);
          setOffline("");
          next();
        }).catch((error: unknown) => {
          if (!alive) return;
          if (error instanceof CompanionError && error.status === 401) return fail(error, "");
          // Say so, rather than leave an old "Ready" on screen.
          setOffline(error instanceof Error ? error.message : "Cannot reach OpenDual.");
          next();
        });
      }, REFRESH_MS);
    };
    next();
    const state = AppState.addEventListener("change", (now) => { if (now === "active") void load(); });
    return () => {
      alive = false;
      clearTimeout(timer);
      state.remove();
    };
  }, [client, load, fail, unpaired]);

  return {
    people, who, setWho,
    items: chats?.who === who ? chats.items : [],
    loading, problem, offline,
    waiting: people.activity.filter((item) => item.state === "waiting"),
    workingIds: new Set(people.activity.filter((item) => item.state === "working").map((item) => item.conversationId)),
    load,
  };
}

interface ChatGroup {
  id: string;
  label: string;
  items: Conversation[];
}

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const yearFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function groupLabel(at: number): string {
  const day = new Date(at);
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (start === todayStart) return "Today";
  if (start === todayStart - 86_400_000) return "Yesterday";
  return day.getFullYear() === now.getFullYear() ? dayFormat.format(at) : yearFormat.format(at);
}

function buildGroups(items: Conversation[]): ChatGroup[] {
  const groups: ChatGroup[] = [];
  for (const item of items) {
    const label = groupLabel(item.createdAt);
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(item);
    else groups.push({ id: `g-${label}`, label, items: [item] });
  }
  return groups;
}

export function ConversationsScreen({ client, data, onOpen, onBot, onAddBot, onUnpair, computer, onSwitch, onSetup, onUsage }: {
  client: CompanionClient;
  /** The name of the computer these chats are on. */
  computer: string;
  onSwitch: () => void;
  /** Opens setup for a computer whose Dual has not been set up. */
  onSetup: () => void;
  onUsage: () => void;
  data: ConversationsData;
  onOpen: (chat: OpenChat) => void;
  /** Opens a bot's own page. */
  onBot: (id: string) => void;
  onAddBot: () => void;
  onUnpair: () => Promise<void>;
}) {
  const { tokens } = useTheme();
  const [creating, setCreating] = useState(false);
  const [createProblem, setCreateProblem] = useState("");
  const [query, setQuery] = useState("");
  const { people, who, setWho, items, loading, problem, offline, waiting, workingIds, load } = data;
  const unpaired = problem?.unpaired ?? false;

  const current = profileOf(people, who) ?? people.counterparts[0] ?? solo.counterparts[0]!;
  const status = statusOf(current.id, people.activity);
  // Areas only help once there are some: until then everyone is in one row, as before.
  const groups = people.dual ? dualGroups(people.counterparts, people.dual) : [];
  const group = groups.find(({ items: members }) => members.some(({ id }) => id === current.id));
  const row = group?.items ?? people.counterparts;
  const currentWaiting = waiting.filter((item) => item.counterpartId === current.id);

  async function create() {
    if (creating || unpaired) return;
    setCreating(true);
    setCreateProblem("");
    try {
      const conversation = await client.call({
        op: "createConversation", title: "From my phone", ...(current.id !== DEFAULT_COUNTERPART_ID && { counterpartId: current.id }),
      });
      onOpen({ conversation, counterpart: current });
    } catch (error) {
      // It may have been created anyway, so show the list again before another try.
      if (error instanceof CompanionError && error.outcomeUnknown) await load();
      setCreateProblem(error instanceof Error ? error.message : "Could not start a chat.");
      setCreating(false);
    }
  }

  const trimmed = query.trim().toLowerCase();
  const filtered = trimmed
    ? items.filter((item) => item.title.toLowerCase().includes(trimmed))
    : items;
  const days = buildGroups(filtered);

  const statusColor = status.tone === "waiting" ? tokens.warn : status.tone === "working" ? tokens.live : tokens.lineStrong;
  const statusBg = status.tone === "waiting" ? tokens.warnSurface : status.tone === "working" ? tokens.accentSurface : tokens.raised;
  const statusInk = status.tone === "waiting" ? tokens.warn : status.tone === "working" ? tokens.accentInk : tokens.text2;

  const headerActions = <>
    <Pressable accessibilityRole="button" accessibilityLabel="Usage: what is left of your AI plan and credits" onPress={onUsage}
      style={({ pressed }) => ({ width: 48, height: 48, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}>
      <Gauge size={22} color={tokens.text2} />
    </Pressable>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`New chat with ${current.name}`}
      accessibilityState={{ disabled: creating || unpaired, busy: creating }}
      disabled={creating || unpaired}
      onPress={() => void create()}
      style={({ pressed }) => [
        styles.newChatIcon,
        {
          backgroundColor: tokens.primary,
          opacity: creating || unpaired ? 0.5 : pressed ? 0.8 : 1,
        },
      ]}
    >
      {creating ? <ActivityIndicator size="small" color={tokens.onPrimary} /> : <Plus size={21} color={tokens.onPrimary} strokeWidth={2.4} />}
    </Pressable>
  </>;

  const listHeader = (
    <View style={styles.listHeader}>
      {people.dual === null && (
        <Pressable accessibilityRole="button" onPress={onSetup}
          style={({ pressed }) => [styles.waitingCard, { backgroundColor: tokens.surface, borderColor: tokens.line, opacity: pressed ? 0.85 : 1 }]}>
          <View style={styles.grow}>
            <Text style={[styles.waitingTitle, { color: tokens.text }]}>Set up your Dual</Text>
            <Text style={[styles.waitingSub, { color: tokens.text2 }]}>Say what you do, and get bots for each part of your work.</Text>
          </View>
          <ChevronRight size={18} color={tokens.text2} />
        </Pressable>
      )}
      {groups.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" contentContainerStyle={styles.areas}>
          {groups.map(({ key, label, items: members }) => {
            const selected = key === group?.key;
            const needsYou = members.some(({ id }) => statusOf(id, people.activity).tone === "waiting");
            return (
              <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={needsYou ? `${label}, waiting for you` : label}
                onPress={() => { if (!selected) setWho(members[0]!.id); }}
                style={[styles.area, { backgroundColor: selected ? tokens.raised : "transparent", borderColor: selected ? tokens.lineStrong : tokens.line }]}>
                <Text numberOfLines={1} style={{ color: selected ? tokens.text : tokens.text2, fontSize: 14, fontFamily: selected ? fonts.semiBold : fonts.sans }}>{label}</Text>
                {needsYou && <View style={[styles.statusDot, { backgroundColor: tokens.warn }]} />}
              </Pressable>
            );
          })}
        </ScrollView>
      )}
      {(row.length > 1 || people.dual) && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          accessibilityRole="radiogroup"
          contentContainerStyle={styles.switcher}
        >
          {row.map((item) => {
            const { text, tone } = statusOf(item.id, people.activity);
            const selected = item.id === current.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => setWho(item.id)}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                accessibilityLabel={`${item.name}, ${item.role}. ${text}`}
                style={[
                  styles.switcherItem,
                  {
                    backgroundColor: selected ? tokens.surface : "transparent",
                    borderColor: selected ? tokens.lineStrong : "transparent",
                  },
                ]}
              >
                <View>
                  <Avatar profile={item} size={42} state={tone} />
                  {tone !== "idle" && (
                    <View
                      style={[
                        styles.presenceDot,
                        {
                          borderColor: selected ? tokens.surface : tokens.bg,
                          backgroundColor: tone === "waiting" ? tokens.warn : tokens.live,
                        },
                      ]}
                    />
                  )}
                </View>
                <Text
                  style={{
                    color: selected ? tokens.text : tokens.text2,
                    fontSize: 12,
                    fontFamily: selected ? fonts.semiBold : fonts.sans,
                  }}
                  numberOfLines={1}
                >
                  {item.name}
                </Text>
              </Pressable>
            );
          })}
          {people.dual && (
            <Pressable accessibilityRole="button" accessibilityLabel="Add a bot" onPress={onAddBot} style={[styles.switcherItem, { borderColor: "transparent" }]}>
              <View style={[styles.addBot, { borderColor: tokens.lineStrong }]}><Plus size={20} color={tokens.text2} /></View>
              <Text style={{ color: tokens.text2, fontSize: 12, fontFamily: fonts.sans }}>Add a bot</Text>
            </Pressable>
          )}
        </ScrollView>
      )}

      {/* Selected counterpart spotlight card */}
      <Pressable accessibilityRole="button" accessibilityLabel={`About ${current.name}, ${current.role}. ${current.paused ? "Paused" : status.text}`} onPress={() => onBot(current.id)}
        style={({ pressed }) => [styles.heroCard, { backgroundColor: pressed ? tokens.railHover : tokens.surface, borderColor: tokens.line }]}>
        <Avatar key={current.id} profile={current} size={48} state={status.tone} />
        <View style={styles.heroInfo}>
          <Text style={[styles.heroName, { color: tokens.text }]} numberOfLines={1}>{current.name}</Text>
          <Text style={[styles.heroRole, { color: tokens.text2 }]} numberOfLines={1}>{current.id === DEFAULT_COUNTERPART_ID ? people.dual?.title ?? current.role : current.role}</Text>
        </View>
        <View style={[styles.statusPill, { backgroundColor: statusBg }]}>
          <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
          <Text style={[styles.statusText, { color: statusInk }]} numberOfLines={1}>{current.paused ? "Paused" : status.text}</Text>
        </View>
        <ChevronRight size={18} color={tokens.text3} />
      </Pressable>

      {/* Subtle shortcut if this Dual has an approval waiting */}
      {currentWaiting.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open ${currentWaiting[0]!.title}, needs approval`}
          onPress={() => onOpen({ conversation: { id: currentWaiting[0]!.conversationId, title: currentWaiting[0]!.title }, counterpart: current })}
          style={({ pressed }) => [
            styles.waitingCard,
            { backgroundColor: tokens.warnSurface, borderColor: tokens.warnLine, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <View style={[styles.statusDot, { backgroundColor: tokens.warn }]} />
          <View style={styles.grow}>
            <Text style={[styles.waitingTitle, { color: tokens.warn }]} numberOfLines={1}>
              {currentWaiting.length === 1 ? "Approval waiting" : `${currentWaiting.length} approvals waiting`}
            </Text>
            <Text style={[styles.waitingSub, { color: tokens.text2 }]} numberOfLines={1}>{currentWaiting[0]!.title}</Text>
          </View>
          <ChevronRight size={18} color={tokens.warn} />
        </Pressable>
      )}

      {/* Search bar */}
      <View style={[styles.searchBox, { borderColor: tokens.line, backgroundColor: tokens.field }]}>
        <Search size={17} color={tokens.text3} />
        <TextInput
          accessibilityLabel="Search chats"
          placeholder="Search conversations…"
          placeholderTextColor={tokens.text3}
          value={query}
          onChangeText={setQuery}
          style={[styles.searchInput, { color: tokens.text }]}
        />
        {query ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            onPress={() => setQuery("")}
            style={styles.clearButton}
          >
            <X size={16} color={tokens.text3} />
          </Pressable>
        ) : null}
      </View>

      {filtered.length > 0 && (
        <View style={styles.sectionMeta}>
          <Text style={[styles.sectionMetaText, { color: tokens.text3 }]}>
            {trimmed ? `${filtered.length} matching` : `${items.length} ${items.length === 1 ? "chat" : "chats"}`}
          </Text>
        </View>
      )}
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]}>
      <Header title="OpenDual" subtitle={computer} actions={headerActions}
        onSubtitle={{ label: `Showing ${computer}. Switch computer or server.`, press: onSwitch }} />
      {problem || offline !== "" ? (
        <Banner
          tone="warn"
          text={problem?.text ?? `Couldn’t refresh. ${offline}`}
          actionLabel={unpaired ? "Pair again" : undefined}
          onAction={unpaired ? () => void onUnpair() : undefined}
        />
      ) : null}
      {createProblem ? (
        <Banner
          tone="error"
          text={createProblem}
          actionLabel="Retry"
          onAction={() => { setCreateProblem(""); void create(); }}
        />
      ) : null}

      {loading && !items.length ? (
        <>
          {listHeader}
          <SkeletonRows count={5} />
        </>
      ) : problem && !items.length ? (
        <ErrorState message={problem.text} onRetry={() => void load()} />
      ) : (
        <FlatList<ChatGroup>
          data={days}
          keyExtractor={(group) => group.id}
          ListHeaderComponent={listHeader}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} tintColor={tokens.accentInk} />}
          ListEmptyComponent={trimmed ? (
            <EmptyState
              title="No matches"
              body={`No chats with ${current.name} match “${query.trim()}”.`}
              actionLabel="Clear search"
              onAction={() => setQuery("")}
            />
          ) : (
            <EmptyState
              title={`No chats with ${current.name} yet`}
              body="Tap the + button above to start a conversation, or create one on your computer."
              actionLabel={`New chat with ${current.name}`}
              onAction={() => void create()}
            />
          )}
          renderItem={({ item: group }) => (
            <View style={styles.group}>
              <Text style={[styles.groupLabel, { color: tokens.text3 }]}>{group.label}</Text>
              <View style={[styles.groupCard, { backgroundColor: tokens.surface, borderColor: tokens.line }]}>
                {group.items.map((item, index) => {
                  const working = workingIds.has(item.id);
                  const isLast = index === group.items.length - 1;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.title}${working ? ". Working" : ""}`}
                      onPress={() => onOpen({ conversation: item, counterpart: current })}
                      style={({ pressed }) => [
                        styles.chatRow,
                        !isLast && { borderBottomColor: tokens.line, borderBottomWidth: StyleSheet.hairlineWidth },
                        pressed && { backgroundColor: tokens.railHover },
                      ]}
                    >
                      <View style={[styles.chatIcon, { backgroundColor: working ? tokens.accentSurface : tokens.raised }]}>
                        <MessageSquarePlus size={16} color={working ? tokens.accentInk : tokens.text2} />
                      </View>
                      <View style={styles.grow}>
                        <Text style={[styles.chatTitle, { color: tokens.text }]} numberOfLines={1}>{item.title}</Text>
                        {working ? (
                          <View style={styles.workingRow}>
                            <View style={[styles.workingDot, { backgroundColor: tokens.live }]} />
                            <Text style={[styles.workingText, { color: tokens.accentInk }]}>Working…</Text>
                          </View>
                        ) : (
                          <Text style={[styles.chatTime, { color: tokens.text3 }]}>{timeFormat.format(item.createdAt)}</Text>
                        )}
                      </View>
                      <ChevronRight size={17} color={tokens.text3} />
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  newChatIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 4,
  },
  listContent: { paddingBottom: 28 },
  listHeader: { paddingHorizontal: 16, paddingTop: 14, gap: 12 },
  areas: { gap: 8 },
  area: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 48, maxWidth: 200, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1 },
  switcher: { gap: 8, paddingBottom: 2 },
  switcherItem: {
    width: 76,
    alignItems: "center",
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 14,
    borderWidth: 1,
  },
  addBot: { width: 42, height: 42, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  presenceDot: {
    position: "absolute",
    right: -2,
    bottom: -2,
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
  },
  heroCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  heroInfo: { flex: 1, minWidth: 0, gap: 2 },
  heroName: { fontSize: 18, fontFamily: fonts.bold },
  heroRole: { fontSize: 13, fontFamily: fonts.sans },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { fontSize: 12, fontFamily: fonts.semiBold },
  waitingCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
  },
  waitingTitle: { fontSize: 13, fontFamily: fonts.semiBold },
  waitingSub: { fontSize: 12, fontFamily: fonts.sans },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 13,
    minHeight: 46,
  },
  searchInput: { flex: 1, fontSize: 15, fontFamily: fonts.sans, paddingVertical: 10 },
  clearButton: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  sectionMeta: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 2, paddingTop: 2 },
  sectionMetaText: { fontSize: 12, fontFamily: fonts.semiBold, textTransform: "uppercase", letterSpacing: 0.6 },
  group: { paddingHorizontal: 16, paddingTop: 12, gap: 6 },
  groupLabel: { fontSize: 12, fontFamily: fonts.semiBold, paddingHorizontal: 4, letterSpacing: 0.3 },
  groupCard: { borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  chatRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 62,
  },
  chatIcon: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  chatTitle: { fontSize: 15, fontFamily: fonts.semiBold },
  chatTime: { fontSize: 12, fontFamily: fonts.sans, marginTop: 2 },
  workingRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  workingDot: { width: 6, height: 6, borderRadius: 3 },
  workingText: { fontSize: 12, fontFamily: fonts.medium },
});
