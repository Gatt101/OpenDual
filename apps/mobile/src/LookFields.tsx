// Choosing how a bot looks: its colour, its mascot's parts, or one of the paper characters. A picture of the owner's own is
// chosen at the computer.
import { avatarOf, mascotLabels, mascotSecond, palette, worn, type Color } from "@opendual/conversation";
import { counterpartAvatarPresets, mascotFor, type CounterpartAvatar, type Mascot } from "@opendual/protocol";
import type { PhoneBot } from "@opendual/protocol/companion";
import { Check } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Avatar } from "./Avatar";
import { Button } from "./components";
import { fonts, useTheme } from "./theme";

const colorNames: Record<Color, string> = { sky: "Blue", coral: "Coral", lilac: "Lilac", lime: "Lime", amber: "Amber" };
const keysOf = <Key extends string>(labels: Record<Key, string>) => Object.keys(labels) as Key[];
const named = (id: string) => id[0]!.toUpperCase() + id.slice(1);

export function LookFields({ bot, color, avatar, onColor, onAvatar }: {
  bot: PhoneBot; color: Color; avatar: CounterpartAvatar; onColor: (color: Color) => void; onAvatar: (avatar: CounterpartAvatar) => void;
}) {
  const { tokens, scheme } = useTheme();
  const dark = scheme === "dark";
  const [open, setOpen] = useState(false);
  /** The parts to go back to after a look at the paper characters. */
  const [last, setLast] = useState<Mascot>(() => avatar.kind === "mascot" ? avatar : mascotFor({ id: bot.id, templateId: bot.templateId }));
  const pick = (mascot: Mascot) => { setLast(mascot); onAvatar(mascot); };
  const shown = { ...bot, color };
  const saved = avatarOf(bot);
  const current = avatar.kind === "mascot" ? avatar : undefined;

  const group = (label: string, children: ReactNode) => (
    <View style={{ gap: 6 }}>
      <Text style={[styles.label, { color: tokens.text }]}>{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.wrap}>{children}</View>
    </View>
  );
  const choice = (label: string, checked: boolean, onPress: () => void, children: ReactNode) => (
    <Pressable key={label} accessibilityRole="radio" accessibilityState={{ checked }} accessibilityLabel={label} onPress={onPress}
      style={[styles.tile, { borderColor: checked ? tokens.live : tokens.line, borderWidth: checked ? 2 : 1 }]}>{children}</Pressable>
  );
  const swatch = (label: string, fill: string, checked: boolean, onPress: () => void, mark = "#1e1e1a") => (
    <Pressable key={label} accessibilityRole="radio" accessibilityState={{ checked }} accessibilityLabel={label} onPress={onPress} style={styles.swatch}>
      <View style={[styles.dot, { backgroundColor: fill, borderColor: checked ? tokens.text : tokens.line }]}>
        {checked && <Check size={16} color={mark} strokeWidth={3} />}
      </View>
    </Pressable>
  );
  const picture = (look: CounterpartAvatar) => <Avatar profile={{ ...shown, avatar: look }} size={44} held />;

  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        <Avatar profile={{ ...shown, avatar }} size={72} />
        <Button label={open ? "Hide choices" : "Change its look"} variant="secondary" onPress={() => setOpen(!open)} />
      </View>
      {group("Colour", keysOf(palette).map((key) => swatch(colorNames[key], palette[key], key === color, () => onColor(key))))}
      {open && <>
        {saved.kind === "upload" && group("Your own picture", choice("Your own picture", avatar.kind === "upload", () => onAvatar(saved), picture(saved)))}
        {group("Mascot", keysOf(mascotLabels.body).map((body) => choice(mascotLabels.body[body], current?.body === body, () => pick({ ...last, body }), picture({ ...last, body }))))}
        {current && <>
          {group("Second colour", keysOf(mascotLabels.second).filter((second) => second !== color).map((second) => swatch(mascotLabels.second[second], mascotSecond(second, dark), worn(current, color).second === second,
            () => pick({ ...current, second }), second === "plum" || (second === "ink" && !dark) ? "#ffffff" : undefined)))}
          {group("Eyes", keysOf(mascotLabels.eyes).map((eyes) => choice(mascotLabels.eyes[eyes], current.eyes === eyes, () => pick({ ...current, eyes }), picture({ ...current, eyes }))))}
          {group("Movement", keysOf(mascotLabels.move).map((move) => choice(mascotLabels.move[move], current.move === move, () => pick({ ...current, move }),
            <Text style={[styles.word, { color: tokens.text }]}>{mascotLabels.move[move]}</Text>)))}
        </>}
        {group("Paper characters", counterpartAvatarPresets.map((id) => choice(named(id), avatar.kind === "preset" && avatar.id === id,
          () => onAvatar({ kind: "preset", id }), picture({ kind: "preset", id }))))}
      </>}
    </View>
  );
}

/** Whether two looks are the same, however each was written down. */
export const sameLook = (left: CounterpartAvatar, bot: PhoneBot) => JSON.stringify(left) === JSON.stringify(avatarOf(bot));

const styles = StyleSheet.create({
  label: { fontSize: 13, fontFamily: fonts.medium },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: { minWidth: 60, minHeight: 60, padding: 6, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  word: { paddingHorizontal: 10, fontSize: 14, fontFamily: fonts.sans },
  swatch: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  dot: { width: 32, height: 32, borderRadius: 16, borderWidth: 2, alignItems: "center", justifyContent: "center" },
});
