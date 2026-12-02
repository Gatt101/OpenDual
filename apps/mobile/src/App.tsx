import type { Conversation } from "@opendual/protocol";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ChatScreen } from "./ChatScreen";
import { ConversationsScreen } from "./ConversationsScreen";
import { PairScreen } from "./PairScreen";
import { clearSession, clientFor, loadSession, saveSession, type Session } from "./session";
import { colors, shared } from "./theme";

export function App() {
  // undefined while the saved pairing loads; null when this phone is not paired.
  const [session, setSession] = useState<Session | null>();
  const [conversation, setConversation] = useState<Conversation | null>(null);
  useEffect(() => {
    void loadSession().then(setSession);
  }, []);
  const client = useMemo(() => (session ? clientFor(session.pairing) : null), [session]);

  async function unpair() {
    await clearSession();
    setConversation(null);
    setSession(null);
  }

  let screen;
  if (session === undefined) {
    screen = <View style={[shared.screen, { justifyContent: "center" }]}><ActivityIndicator color={colors.rail} /></View>;
  } else if (!session || !client) {
    screen = <PairScreen onPaired={async (paired) => {
      await saveSession(paired);
      setSession(paired);
    }} />;
  } else if (conversation) {
    screen = <ChatScreen client={client} conversation={conversation} onBack={() => setConversation(null)} onUnpaired={unpair} />;
  } else {
    screen = <ConversationsScreen client={client} name={session.name} onOpen={setConversation} onUnpair={unpair} />;
  }

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.rail }} edges={["top", "left", "right"]}>
        <View style={{ flex: 1, backgroundColor: colors.paper }}>{screen}</View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
