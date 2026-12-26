import { DMSans_400Regular } from "@expo-google-fonts/dm-sans/400Regular";
import { DMSans_500Medium } from "@expo-google-fonts/dm-sans/500Medium";
import { DMSans_600SemiBold } from "@expo-google-fonts/dm-sans/600SemiBold";
import { DMSans_700Bold } from "@expo-google-fonts/dm-sans/700Bold";
import { InstrumentSerif_400Regular } from "@expo-google-fonts/instrument-serif/400Regular";
import type { CompanionClient } from "@opendual/companion-client";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { CalendarClock, Inbox, MessagesSquare, Settings as SettingsIcon } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BackHandler, Linking, Pressable, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { AddBotScreen } from "./AddBotScreen";
import { AutomationsScreen } from "./AutomationsScreen";
import { BotScreen } from "./BotScreen";
import { ChatScreen } from "./ChatScreen";
import { addComputer, loadComputers, removeComputer, showComputer, type Computer, type Computers } from "./computers";
import { ComputerList } from "./ComputerList";
import { Banner, BottomSheet, SkeletonRows } from "./components";
import { ConversationsScreen, profileOf, useConversationsData, type OpenChat } from "./ConversationsScreen";
import { InboxScreen } from "./InboxScreen";
import { useKeyboardHeight } from "./keyboard";
import { fonts, ThemeProvider, useTheme } from "./theme";
import { PairScreen } from "./PairScreen";
import { clientFor, store } from "./session";
import { SetupScreen, type SetupDone } from "./SetupScreen";
import { SettingsScreen } from "./SecondaryScreens";
import { UsageScreen } from "./UsageScreen";

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

type Tab = "chats" | "inbox" | "automations" | "settings";

const tabs: { id: Tab; label: string; Icon: typeof MessagesSquare }[] = [
  { id: "chats", label: "Chats", Icon: MessagesSquare },
  { id: "inbox", label: "Inbox", Icon: Inbox },
  { id: "automations", label: "Automations", Icon: CalendarClock },
  { id: "settings", label: "Settings", Icon: SettingsIcon },
];

function TabBar({ tab, setTab, pending }: { tab: Tab; setTab: (tab: Tab) => void; pending: number }) {
  const { tokens } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flexDirection: "row", backgroundColor: tokens.bgRail, borderTopColor: tokens.line, borderTopWidth: 1, paddingBottom: insets.bottom }}>
      {tabs.map(({ id, label, Icon }) => {
        const selected = tab === id;
        const showBadge = id === "inbox" && pending > 0;
        return (
          <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected }}
            accessibilityLabel={showBadge ? `${label}, ${pending} waiting` : label}
            onPress={() => setTab(id)} style={{ flex: 1, minHeight: 56, alignItems: "center", justifyContent: "center", gap: 2 }}>
            <View>
              <Icon size={22} color={selected ? tokens.accentInk : tokens.text3} />
              {showBadge && (
                <View style={{ position: "absolute", top: -4, right: -10, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: tokens.warn, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 }}>
                  <Text style={{ color: tokens.onAccent, fontSize: 11, fontFamily: fonts.bold }}>{pending > 99 ? "99+" : pending}</Text>
                </View>
              )}
            </View>
            <Text style={{ color: selected ? tokens.accentInk : tokens.text3, fontSize: 12, fontFamily: selected ? fonts.semiBold : fonts.sans }}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function PairedApp({ client, computer, computers, onShow, onAdd, onRemove, onPairAgain }: {
  client: CompanionClient; computer: Computer; computers: Computers;
  onShow: (id: string) => void; onAdd: () => void; onRemove: () => Promise<void>; onPairAgain: () => Promise<void>;
}) {
  const { tokens } = useTheme();
  const insets = useSafeAreaInsets();
  /** A page without the tabs under it ends above Android's own buttons. */
  const page = { flex: 1, backgroundColor: tokens.bg, paddingBottom: insets.bottom };
  const [tab, setTab] = useState<Tab>("chats");
  const [chat, setChat] = useState<OpenChat | null>(null);
  /** The bot whose page is open, or "new" while adding one. */
  const [bot, setBot] = useState<string>();
  const [usage, setUsage] = useState(false);
  const [switching, setSwitching] = useState(false);
  /** A form fills the tab, so the tabs are put away until it closes. */
  const [form, setForm] = useState(false);
  const data = useConversationsData(client);
  /** Setup opened by the owner, or put off. A computer nobody has used yet opens it by itself. */
  const [setup, setSetup] = useState<"open" | "later">();
  const settingUp = setup === "open" || (setup === undefined && data.people.fresh === true);

  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (chat || settingUp || bot || form || usage) return false; // The screen on top handles it: a sheet or step first, then back to the tab under it.
      if (tab !== "chats") { setTab("chats"); return true; }
      return false;
    });
    return () => back.remove();
  }, [chat, tab, settingUp, bot, form, usage]);

  /** Goes straight to a new bot's own chat, with its first job written out. */
  async function openNew({ bot, draft }: SetupDone) {
    setSetup("later");
    setBot(undefined);
    if (!bot) return data.load();
    data.setWho(bot); // reads the new bots and this one's chats
    try {
      const [people, chats] = await Promise.all([client.counterparts(), client.call({ op: "conversations", counterpartId: bot })]);
      const counterpart = people?.counterparts.find(({ id }) => id === bot);
      if (counterpart && chats[0]) setChat({ conversation: chats[0], counterpart, draft });
    } catch {
      // The bots exist; Chats shows them, or says why it cannot.
    }
  }

  if (settingUp) {
    return <SetupScreen client={client} computer={computer.label} onDone={(done) => void openNew(done)} onLater={() => setSetup("later")} />;
  }

  if (chat) {
    return (
      <View style={{ flex: 1, backgroundColor: tokens.bg }}>
        <ChatScreen key={chat.conversation.id} client={client} conversation={chat.conversation} counterpart={chat.counterpart} firstDraft={chat.draft} firstAttachments={chat.attachments}
          onBack={() => setChat(chat.from ?? null)} onUnpaired={onPairAgain}
          onPart={(part, unsent) => setChat({
            conversation: { id: part.conversationId, title: part.title }, from: { ...chat, ...unsent },
            // A bot archived since is no longer listed, but its chat still opens.
            counterpart: profileOf(data.people, part.counterpartId) ?? { id: part.counterpartId, name: part.name, role: "", templateId: "custom", color: undefined, avatar: undefined },
          })} />
      </View>
    );
  }

  if (bot === "new") {
    return <View style={page}><AddBotScreen client={client} data={data} onDone={(done) => void openNew(done)} onBack={() => setBot(undefined)} /></View>;
  }
  if (bot) {
    return <View style={page}><BotScreen key={bot} client={client} data={data} id={bot} onOpen={setChat} onBack={() => setBot(undefined)} /></View>;
  }

  if (usage) return <UsageScreen client={client} onBack={() => setUsage(false)} />;

  return (
    <View style={{ flex: 1, backgroundColor: tokens.bg }}>
      <View style={form ? page : { flex: 1, backgroundColor: tokens.bg }}>
        {tab === "chats" && <ConversationsScreen client={client} data={data} onOpen={setChat} onBot={setBot} onAddBot={() => setBot("new")} onUnpair={onPairAgain}
          computer={computer.label} onSwitch={() => setSwitching(true)} onSetup={() => setSetup("open")} onUsage={() => setUsage(true)} />}
        {tab === "inbox" && <InboxScreen client={client} data={data} onOpen={setChat} onUnpair={onPairAgain} />}
        {tab === "automations" && <AutomationsScreen client={client} data={data} onOpen={setChat} onForm={setForm} />}
        {tab === "settings" && <SettingsScreen client={client} deviceName={computer.name} computer={computer.label} computers={computers}
          onShow={onShow} onAdd={onAdd} onUnpair={onRemove} onForm={setForm} />}
      </View>
      {!form && <TabBar tab={tab} setTab={setTab} pending={data.waiting.length} />}
      <BottomSheet visible={switching} title="Computers and servers" onClose={() => setSwitching(false)}>
        <ComputerList computers={computers} onShow={(id) => { setSwitching(false); onShow(id); }} onAdd={() => { setSwitching(false); onAdd(); }} />
      </BottomSheet>
    </View>
  );
}

function Shell({ fontsReady }: { fontsReady: boolean }) {
  const { tokens, scheme } = useTheme();
  const keyboard = useKeyboardHeight();
  // undefined while the saved pairings load.
  const [computers, setComputers] = useState<Computers>();
  const [loadFailed, setLoadFailed] = useState(false);
  /** Set while the owner pairs one more computer. */
  const [adding, setAdding] = useState<{ label?: string }>();
  const [openedLink, setOpenedLink] = useState<string>();
  const active = computers?.active ?? null;
  const client = useMemo(() => (active ? clientFor(active.pairing) : null), [active]);

  useEffect(() => {
    void loadComputers(store).then(setComputers).catch(() => { setComputers({ active: null, all: [] }); setLoadFailed(true); });
  }, []);

  // An opendual://pair link, scanned with the phone's own camera app, opens the pairing screen.
  useEffect(() => {
    const open = (url: string | null | undefined) => {
      if (!url?.startsWith("opendual://pair")) return;
      setOpenedLink(url);
      setAdding((now) => now ?? {});
    };
    void Linking.getInitialURL().then(open).catch(() => undefined);
    const subscription = Linking.addEventListener("url", ({ url }) => open(url));
    return () => subscription.remove();
  }, []);

  const closePairing = useCallback(() => { setAdding(undefined); setOpenedLink(undefined); }, []);

  const paired = useCallback(async (computer: Computer) => {
    await addComputer(store, computer);
    setComputers(await loadComputers(store));
    setLoadFailed(false);
    closePairing();
  }, [closePairing]);

  function show(id: string) {
    if (id === active?.pairing.deviceId) return;
    setComputers((now) => now && { ...now, active: now.all.find(({ pairing }) => pairing.deviceId === id) ?? now.active });
    void showComputer(store, id).catch(() => undefined); // only which one opens first next time is lost
  }

  async function remove(computer: Computer) {
    await removeComputer(store, computer.pairing.deviceId);
    setComputers(await loadComputers(store));
  }

  let screen;
  if (computers === undefined) {
    screen = (
      <View style={{ flex: 1, backgroundColor: tokens.bg }}>
        <View style={{ paddingTop: 20 }}>
          <SkeletonRows count={6} />
        </View>
      </View>
    );
  } else if (!active || !client || adding) {
    screen = (
      <View style={{ flex: 1 }}>
        {loadFailed ? <Banner tone="warn" text="Your pairing could not be read, so pair this phone again." /> : null}
        <PairScreen onPaired={paired} onCancel={active ? closePairing : undefined} openedLink={openedLink}
          suggestedLabel={adding?.label ?? (active ? `Computer ${computers.all.length + 1}` : "My computer")} />
      </View>
    );
  } else {
    screen = <PairedApp key={active.pairing.deviceId} client={client} computer={active} computers={computers}
      onShow={show} onAdd={() => setAdding({})} onRemove={() => remove(active)}
      onPairAgain={async () => { await remove(active); setAdding({ label: active.label }); }} />;
  }

  return (
    <>
      <StatusBar style={scheme === "dark" ? "light" : "dark"} />
      <SafeAreaView style={{ flex: 1, backgroundColor: tokens.bg }} edges={["top", "left", "right"]}>
        {/* Every screen ends above the keyboard, so what is being typed stays in view. */}
        <View style={{ flex: 1, paddingBottom: keyboard }}>
          {fontsReady ? screen : <View style={{ flex: 1, backgroundColor: tokens.bg }} />}
        </View>
      </SafeAreaView>
    </>
  );
}

export function App() {
  const [fontsLoaded, fontError] = useFonts({
    [fonts.sans]: DMSans_400Regular,
    [fonts.medium]: DMSans_500Medium,
    [fonts.semiBold]: DMSans_600SemiBold,
    [fonts.bold]: DMSans_700Bold,
    [fonts.display]: InstrumentSerif_400Regular,
  });
  const fontsReady = fontsLoaded || !!fontError;

  useEffect(() => {
    if (fontsReady) void SplashScreen.hideAsync().catch(() => undefined);
  }, [fontsReady]);

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <Shell fontsReady={fontsReady} />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
