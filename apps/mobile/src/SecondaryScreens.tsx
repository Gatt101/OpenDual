import type { CompanionClient } from "@opendual/companion-client";
import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { ChevronRight } from "lucide-react-native";
import { BottomSheet, Button, Card, Header, ListRow, SegmentedControl, SwitchRow } from "./components";
import { ComputerList } from "./ComputerList";
import type { Computers } from "./computers";
import { NotesScreen } from "./NotesScreen";
import { useNotificationState } from "./notifications";
import { fonts, useTheme, type ThemePreference } from "./theme";
import appConfig from "../app.json";

export function SettingsScreen({ client, deviceName, computer, computers, onShow, onAdd, onUnpair, onForm }: {
  client: CompanionClient; deviceName: string; computer: string; computers: Computers; onShow: (id: string) => void; onAdd: () => void; onUnpair: () => Promise<void>;
  /** The notes are open, or closed again. */
  onForm?: (open: boolean) => void;
}) {
  const { tokens, preference, setPreference } = useTheme();
  const [confirming, setConfirming] = useState(false);
  const [notes, setNotes] = useState(false);
  const news = useNotificationState();
  useEffect(() => { onForm?.(notes); return () => onForm?.(false); }, [onForm, notes]);
  if (notes) return <NotesScreen client={client} computer={computer} onBack={() => setNotes(false)} />;
  return (
    <View style={{ flex: 1, backgroundColor: tokens.bg }}>
      <Header title="Settings" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
        <View style={{ gap: 8 }}>
          <Text style={{ color: tokens.text, fontSize: 15, fontFamily: fonts.semiBold }}>Computers and servers</Text>
          <ComputerList computers={computers} onShow={onShow} onAdd={onAdd} />
        </View>
        <View style={{ gap: 8 }}>
          <Text style={{ color: tokens.text, fontSize: 15, fontFamily: fonts.semiBold }}>Appearance</Text>
          <SegmentedControl<ThemePreference> accessibilityLabel="Appearance"
            options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
            value={preference} onChange={setPreference} />
          <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>
            System follows your phone’s light or dark setting.
          </Text>
        </View>
        <Card>
          <ListRow title="Notes for every bot" subtitle="How you like to work, and rules to follow" onPress={() => setNotes(true)} right={<ChevronRight size={18} color={tokens.text3} />} />
        </Card>
        <Card>
          <SwitchRow label="Notifications" value={news.state === "on"} disabled={!news.state} onValueChange={() => void news.change().catch(() => undefined)}
            subtitle={news.state === "blocked" ? "Turned off in your phone’s settings. Tap to open them." : "When a bot needs you or finishes, usually within a few minutes. Longer while your phone sleeps."} />
        </Card>
        <Card>
          <ListRow title="This phone" subtitle={deviceName} />
          <ListRow title="Version" subtitle={appConfig.expo.version} />
        </Card>
        <Button label={`Unpair from ${computer}`} variant="destructive" onPress={() => setConfirming(true)} />
        <Text style={{ color: tokens.text3, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>
          Unpairing removes {computer} from this phone. You’ll need a new pairing code to connect to it again. Your other computers stay paired.
        </Text>
      </ScrollView>
      <BottomSheet visible={confirming} title={`Unpair from ${computer}?`} onClose={() => setConfirming(false)}>
        <Text style={{ color: tokens.text2, fontSize: 14, fontFamily: fonts.sans, lineHeight: 20, textAlign: "center" }}>
          “{deviceName}” will need a new pairing code to connect to {computer} again.
        </Text>
        <Button label="Unpair" variant="destructive" onPress={() => { setConfirming(false); void onUnpair(); }} />
        <Button label="Cancel" variant="secondary" onPress={() => setConfirming(false)} />
      </BottomSheet>
    </View>
  );
}
