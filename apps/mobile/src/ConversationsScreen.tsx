import type { CompanionClient } from "@opendual/companion-client";
import { CompanionError } from "@opendual/companion-client";
import type { Conversation } from "@opendual/protocol";
import { useCallback, useEffect, useState } from "react";
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, shared } from "./theme";

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

export function ConversationsScreen({ client, name, onOpen, onUnpair }: {
  client: CompanionClient;
  name: string;
  onOpen: (conversation: Conversation) => void;
  onUnpair: () => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<{ text: string; unpaired: boolean }>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await client.call({ op: "conversations" });
      setItems([...list].sort((a, b) => b.createdAt - a.createdAt));
      setProblem(undefined);
    } catch (error) {
      setProblem({ text: error instanceof Error ? error.message : "Could not load conversations.", unpaired: error instanceof CompanionError && error.status === 401 });
    } finally {
      setLoading(false);
    }
  }, [client]);
  useEffect(() => { void load(); }, [load]);

  async function create() {
    try {
      onOpen(await client.call({ op: "createConversation", title: "From my phone" }));
    } catch (error) {
      setProblem({ text: error instanceof Error ? error.message : "Could not start a conversation.", unpaired: false });
    }
  }

  return (
    <View style={shared.screen}>
      <View style={shared.header}>
        <Text style={shared.headerTitle}>OpenDual</Text>
        <Pressable onPress={() => Alert.alert("Unpair this phone?", `“${name}” will need a new pairing code to connect again.`, [
          { text: "Cancel", style: "cancel" },
          { text: "Unpair", style: "destructive", onPress: () => void onUnpair() },
        ])}><Text style={shared.headerAction}>Unpair</Text></Pressable>
      </View>
      {problem && (
        <View style={styles.banner}>
          <Text style={shared.error}>{problem.text}</Text>
          {problem.unpaired && <Pressable onPress={() => void onUnpair()}><Text style={styles.bannerAction}>Pair again</Text></Pressable>}
        </View>
      )}
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
        contentContainerStyle={items.length ? undefined : styles.empty}
        ListEmptyComponent={loading ? undefined : <Text style={shared.muted}>No conversations yet. Start one below.</Text>}
        renderItem={({ item }) => (
          <Pressable style={styles.row} onPress={() => onOpen(item)}>
            <Text style={styles.title} numberOfLines={1}>{item.title}</Text>
            <Text style={shared.muted}>{dateFormat.format(item.createdAt)}</Text>
          </Pressable>
        )}
      />
      <View style={[styles.footer, { paddingBottom: 16 + insets.bottom }]}>
        <Pressable style={shared.button} onPress={() => void create()}><Text style={shared.buttonText}>New conversation</Text></Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { padding: 14, gap: 6, backgroundColor: colors.surface, borderBottomColor: colors.line, borderBottomWidth: 1 },
  bannerAction: { color: colors.ink, fontWeight: "700", textDecorationLine: "underline" },
  empty: { padding: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 15, borderBottomColor: colors.line, borderBottomWidth: 1 },
  title: { flex: 1, color: colors.ink, fontSize: 16, fontWeight: "600" },
  footer: { padding: 16, borderTopColor: colors.line, borderTopWidth: 1 },
});
