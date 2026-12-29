// Changing a bot's name, look, area and job. How it speaks comes from the owner's Dual.
import type { CompanionClient } from "@opendual/companion-client";
import { avatarOf, colorKey } from "@opendual/conversation";
import { counterpartProfileSchema, DEFAULT_COUNTERPART_ID, type Area } from "@opendual/protocol";
import type { PhoneBot } from "@opendual/protocol/companion";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Banner, Button, Field, Header, Select, useLeave } from "./components";
import { LookFields, sameLook } from "./LookFields";
import { errorText } from "./remote";
import { fonts, useTheme } from "./theme";

export const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);
/** Said here, since the computer turns the whole request away without naming the box. */
export const nameProblem = (name: string) => !name.trim() || counterpartProfileSchema.shape.name.safeParse(name).success ? ""
  : "OpenDual cannot use one of the characters in this name, such as a combined emoji. Try it without.";

/** The area a bot belongs to. The empty choice is none. */
export function AreaField({ areas, value, onChange }: { areas: Area[]; value: string; onChange: (id: string) => void }) {
  if (!areas.length) return null;
  return <Select label="Area" value={areas.some(({ id }) => id === value) ? value : ""} onChange={onChange}
    options={[...areas.map(({ id, name }) => ({ value: id, label: name })), { value: "", label: "None" }]} />;
}

export function BotForm({ client, bot, areas, working, onDone, onCancel, onRefused }: {
  client: CompanionClient; bot: PhoneBot; areas: Area[];
  /** It has work in progress, which saving stops. */
  working: boolean;
  onDone: () => void; onCancel: () => void;
  /** Reads the bot again, so another try is made against its latest version. */
  onRefused: () => void;
}) {
  const { tokens } = useTheme();
  /** The bot as it was when this opened. Only what differs from it is saved, so a change made elsewhere meanwhile stays. */
  const [opened] = useState(bot);
  const [name, setName] = useState(bot.name);
  const [role, setRole] = useState(bot.role);
  const [color, setColor] = useState(colorKey(bot));
  const [avatar, setAvatar] = useState(avatarOf(bot));
  const [area, setArea] = useState(bot.areaId ?? "");
  const [handles, setHandles] = useState(bot.responsibilities.join("\n"));
  const [style, setStyle] = useState(bot.style);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  // The default Dual's job and instructions are the owner's Dual itself.
  const isDefault = bot.id === DEFAULT_COUNTERPART_ID;
  const odd = nameProblem(name) || nameProblem(role);
  const long = lines(handles).some((line) => line.length > 500) || lines(handles).length > 30;

  const changes = {
    ...(name.trim() !== opened.name && { name: name.trim() }),
    ...(color !== colorKey(opened) && { color }),
    ...(avatar.kind !== "upload" && !sameLook(avatar, opened) && { avatar }),
    ...(role.trim() !== opened.role && { role: role.trim() }),
    ...(lines(handles).join("\n") !== opened.responsibilities.join("\n") && { responsibilities: lines(handles) }),
    ...(style.trim() !== opened.style && { style: style.trim() }),
    ...(area !== (opened.areaId ?? "") && { areaId: area || null }),
  };

  const { back, sheet } = useLeave(Object.keys(changes).length > 0, () => { if (!busy) onCancel(); });

  async function save() {
    if (!Object.keys(changes).length) return onDone();
    setBusy(true);
    setProblem("");
    try {
      // The first try refuses to go over a newer version. After the owner was told, the next one goes on top of it.
      await client.call({ op: "changeBot", counterpartId: bot.id, revision: problem ? bot.revision : opened.revision, ...changes });
      onDone();
    } catch (error) {
      setProblem(errorText(error, "Could not save the changes."));
      setBusy(false);
      onRefused();
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: tokens.bg }}>
      <Header title={`Edit ${bot.name}`} onBack={back} />
      {problem ? <Banner tone="error" text={bot.revision === opened.revision ? problem
        : "This bot has changed since you opened it. Save again to keep your changes too, or go back to see it."} /> : null}
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Field label="Name" value={name} maxLength={80} onChangeText={setName} />
        <LookFields bot={bot} color={color} avatar={avatar} onColor={setColor} onAvatar={setAvatar} />
        {!isDefault && <>
          <Field label="Job" value={role} maxLength={80} onChangeText={setRole} />
          <AreaField areas={areas} value={area} onChange={setArea} />
          <Field label="What it handles, one per line" multiline value={handles} onChangeText={setHandles} />
          {long && <Text accessibilityLiveRegion="polite" style={[styles.note, { color: tokens.warn }]}>Keep it to 30 lines of up to 500 characters.</Text>}
          <Field label="Anything else it should know" multiline value={style} maxLength={500} placeholder="Optional" onChangeText={setStyle} />
          <Text style={[styles.note, { color: tokens.text2 }]}>Its tone and standards come from your Dual.</Text>
          {working && <Text style={[styles.note, { color: tokens.warn }]}>Saving stops what {bot.name} is working on now.</Text>}
        </>}
        {odd ? <Text accessibilityLiveRegion="polite" style={[styles.note, { color: tokens.warn }]}>{odd}</Text> : null}
        <Button label="Save changes" loading={busy} disabled={!name.trim() || !role.trim() || !!odd || long} onPress={() => void save()} />
      </ScrollView>
      {sheet}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 18, paddingBottom: 32 },
  note: { fontSize: 13, lineHeight: 19, fontFamily: fonts.sans },
});
