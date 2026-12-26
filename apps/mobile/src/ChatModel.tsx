// Which AI model answers in one chat: the service first, among those set up on the computer, then one of its models.
import type { CallResult, CompanionClient } from "@opendual/companion-client";
import { Check, ChevronDown } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { BottomSheet } from "./components";
import { errorText, useRemote } from "./remote";
import { fonts, useTheme } from "./theme";

const label = (id: string) => id === "default" ? "Automatic" : id;
type Service = CallResult<"modelServices">[number];

export function ChatModel({ client, conversationId, name, changed }: {
  client: CompanionClient; conversationId: string;
  /** The bot in this chat. */
  name: string;
  /** Another model answers from now on. */
  changed?: () => void;
}) {
  const { tokens } = useTheme();
  const [open, setOpen] = useState(false);
  const { value: chat, problem, busy, load, act } = useRemote(useCallback(() => client.call({ op: "chatModel", conversationId }), [client, conversationId]), "Could not load this chat's model.");
  const [services, setServices] = useState<Service[]>();
  const [service, setService] = useState<string>();
  const [models, setModels] = useState<CallResult<"serviceModels">>();
  const [query, setQuery] = useState("");
  const [unlisted, setUnlisted] = useState("");

  const own = chat?.own ?? null;
  const current = own ?? chat?.usual;

  // The services are read each time the list opens: one may have been set up on the computer since.
  useEffect(() => {
    if (!open) return;
    let wanted = true;
    setServices(undefined);
    setService(undefined);
    setUnlisted("");
    void client.call({ op: "modelServices" }).then((items) => { if (wanted) setServices(items); })
      .catch((error: unknown) => { if (wanted) setUnlisted(errorText(error, "Could not load the AI services.", true)); });
    return () => { wanted = false; };
  }, [open, client]);

  const shown = services?.find(({ id }) => id === (service ?? current?.service.id)) ?? services?.[0];
  const shownId = open ? shown?.id : undefined;
  useEffect(() => {
    if (!shownId) return;
    let wanted = true;
    setModels(undefined);
    setQuery("");
    setUnlisted("");
    void client.call({ op: "serviceModels", service: shownId }).then((items) => { if (wanted) setModels(items); })
      .catch((error: unknown) => { if (wanted) setUnlisted(errorText(error, "Could not load the models.", true)); });
    return () => { wanted = false; };
  }, [shownId, client]);

  async function choose(choice: { service: string; modelId: string } | null) {
    if (await act(() => client.call({ op: "setChatModel", conversationId, choice }), "Could not change the model.")) { setOpen(false); changed?.(); }
  }

  const ownHere = own && own.service.id === shownId ? own.modelId : undefined;
  // ChatGPT picks by itself unless told, and the one in use stays in the list even when the service no longer names it.
  const known: CallResult<"serviceModels"> = models ?? [];
  const missing = [ownHere, shownId === "codex" ? "default" : undefined].filter((id, index, all) => id && all.indexOf(id) === index && !known.some((item) => item.id === id));
  const all = models ? [...missing.map((id) => ({ id: id!, name: undefined })), ...known] : [];
  const found = all.filter((item) => `${item.name ?? ""} ${label(item.id)}`.toLowerCase().includes(query.trim().toLowerCase()));

  const row = (key: string, checked: boolean, title: string, detail: string | undefined, choice: { service: string; modelId: string } | null) => (
    <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked, disabled: busy }} accessibilityLabel={detail ? `${title}. ${detail}` : title}
      disabled={busy} onPress={() => void choose(choice)} style={[styles.row, { borderBottomColor: tokens.line }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: tokens.text, fontSize: 16, fontFamily: fonts.medium }}>{title}</Text>
        {detail ? <Text style={[styles.small, { color: tokens.text2 }]}>{detail}</Text> : null}
      </View>
      {checked && <Check size={18} color={tokens.accentInk} />}
    </Pressable>
  );
  const wrong = unlisted || problem;
  return <>
    <Pressable accessibilityRole="button" onPress={() => { setOpen(true); void load(); }} style={styles.button}
      accessibilityLabel={current ? `AI model for this chat: ${label(current.modelId)}, ${current.service.name}. Change` : "Choose the AI model for this chat"}>
      {/* A router's ids start with who made the model; the model itself is what fits here. */}
      <Text numberOfLines={1} style={[styles.small, styles.name, { color: tokens.text2 }]}>{current ? label(current.modelId).split("/").at(-1) : "Model"}</Text>
      <ChevronDown size={14} color={tokens.text2} />
    </Pressable>
    <BottomSheet visible={open} title="AI model for this chat" onClose={() => setOpen(false)}>
      {chat && <View accessibilityRole="radiogroup">
        {row("usual", !own, `${name}’s usual model`, `${label(chat.usual.modelId)} · ${chat.usual.service.name}`, null)}
      </View>}
      {services && services.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8 }}
        accessibilityRole="radiogroup" accessibilityLabel="AI service">
        {services.map((item) => <Pressable key={item.id} accessibilityRole="radio" accessibilityState={{ checked: item.id === shownId }} accessibilityLabel={item.name} onPress={() => setService(item.id)}
          style={[styles.chip, { borderColor: item.id === shownId ? tokens.accent : tokens.line, backgroundColor: item.id === shownId ? tokens.raised : "transparent" }]}>
          <Text style={{ color: item.id === shownId ? tokens.text : tokens.text2, fontSize: 14, fontFamily: item.id === shownId ? fonts.semiBold : fonts.sans }}>{item.name}</Text>
        </Pressable>)}
      </ScrollView>}
      {wrong ? <Text accessibilityLiveRegion="polite" style={[styles.small, { color: tokens.warn }]}>{wrong}</Text> : null}
      {!models && !wrong && <ActivityIndicator color={tokens.text2} style={{ minHeight: 48 }} />}
      {all.length > 8 && <TextInput accessibilityLabel="Search models" value={query} onChangeText={setQuery} placeholder="Search models" placeholderTextColor={tokens.text3} autoCapitalize="none" autoCorrect={false}
        style={[styles.search, { borderColor: tokens.line, backgroundColor: tokens.field, color: tokens.text }]} />}
      {shownId && models && !unlisted && <>
        <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled" accessibilityRole="radiogroup" accessibilityLabel={`${shown!.name} models`}>
          {found.map((item) => row(item.id, item.id === ownHere, item.name ?? label(item.id), item.name && item.name !== item.id ? item.id : undefined, { service: shownId, modelId: item.id }))}
          {!found.length ? <Text style={[styles.small, { color: tokens.text2 }]}>{query.trim() ? "No models match your search." : "This service lists no models."}</Text> : null}
        </ScrollView>
        <Text style={[styles.small, { color: tokens.text2 }]}>It applies from your next message.</Text>
      </>}
    </BottomSheet>
  </>;
}

const styles = StyleSheet.create({
  button: { minHeight: 48, flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 2, paddingHorizontal: 4 },
  name: { flexShrink: 1 },
  small: { fontSize: 13, lineHeight: 19, fontFamily: fonts.sans },
  chip: { minHeight: 48, justifyContent: "center", borderWidth: 1, borderRadius: 24, paddingHorizontal: 16 },
  search: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, minHeight: 48, fontSize: 16, fontFamily: fonts.sans },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
});
