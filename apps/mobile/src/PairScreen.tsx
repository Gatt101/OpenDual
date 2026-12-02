import { CompanionError } from "@opendual/companion-client";
import { parsePairingLink } from "@opendual/secure-channel";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { clientFor, type Session } from "./session";
import { colors, shared } from "./theme";

const message = (error: unknown) => (error instanceof Error ? error.message : "Pairing did not work. Try again.");

// The link the app was launched with is used once per run, never again after an unpair or a re-render.
let launchLinkHandled = false;

export function PairScreen({ onPaired }: { onPaired: (session: Session) => Promise<void> }) {
  const [permission, requestPermission] = useCameraPermissions();
  const [name, setName] = useState("My phone");
  const [scanning, setScanning] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const busy = useRef(false); // the camera reports the same code many times a second
  const nameRef = useRef(name);
  nameRef.current = name;

  const pair = useCallback(async (link: string) => {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setProblem("");
    try {
      const pairing = parsePairingLink(link.trim());
      const deviceName = nameRef.current.trim().slice(0, 60) || "My phone";
      try {
        await clientFor(pairing).call({ op: "pair", name: deviceName });
      } catch (error) {
        // A sealed "already paired" answer reaches only the holder of this key: an earlier reply was lost.
        if (!(error instanceof CompanionError && error.status === 409 && !error.outcomeUnknown)) throw error;
      }
      setScanning(false);
      await onPaired({ pairing, name: deviceName });
    } catch (error) {
      setProblem(message(error));
      setScanning(false); // stop re-reading a code that just failed; the owner scans again on purpose
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }, [onPaired]);
  const pairRef = useRef(pair);
  pairRef.current = pair;

  // Opening an opendual://pair link (scanned with the phone's own camera app) pairs too.
  useEffect(() => {
    if (!launchLinkHandled) {
      launchLinkHandled = true;
      void Linking.getInitialURL().then((url) => { if (url?.startsWith("opendual://pair")) void pairRef.current(url); });
    }
    const subscription = Linking.addEventListener("url", ({ url }) => { if (url.startsWith("opendual://pair")) void pairRef.current(url); });
    return () => subscription.remove();
  }, []);

  return (
    <View style={shared.screen}>
      <View style={shared.header}><Text style={shared.headerTitle}>Pair with OpenDual</Text></View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.lead}>On your computer, open OpenDual → Settings → Phone, turn on phone access, and choose “Pair a phone”.</Text>
        <Text style={styles.label}>Name this phone</Text>
        <TextInput style={shared.input} value={name} onChangeText={setName} maxLength={60} autoCorrect={false} />
        {scanning && permission?.granted ? (
          <View style={styles.cameraBox}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={working ? undefined : ({ data }) => { void pair(data); }}
            />
            {working && <View style={styles.cameraCover}><ActivityIndicator color="#fff" size="large" /></View>}
          </View>
        ) : (
          <Pressable style={[shared.button, styles.scan]} onPress={async () => {
            setProblem("");
            const granted = permission?.granted || (await requestPermission()).granted;
            if (granted) setScanning(true);
            else setProblem("OpenDual needs the camera to scan the pairing code. Allow it in Android settings.");
          }}>
            <Text style={shared.buttonText}>Scan pairing code</Text>
          </Pressable>
        )}
        {scanning && <Pressable style={shared.buttonLine} onPress={() => setScanning(false)}><Text style={shared.buttonLineText}>Cancel</Text></Pressable>}
        {problem ? <Text style={[shared.error, styles.problem]}>{problem}</Text> : null}
        <Text style={[shared.muted, styles.note]}>
          Your phone must be on the same network as your computer, or on the same Tailscale tailnet. The code works once and
          holds the key that encrypts everything between this phone and your computer.
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, gap: 12 },
  lead: { color: colors.ink, fontSize: 16, lineHeight: 23 },
  label: { color: colors.ink, fontSize: 14, fontWeight: "600", marginTop: 6 },
  scan: { marginTop: 8 },
  cameraBox: { height: 300, borderRadius: 12, overflow: "hidden", backgroundColor: "#000", marginTop: 8 },
  cameraCover: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "#0008", alignItems: "center", justifyContent: "center" },
  problem: { marginTop: 4 },
  note: { marginTop: 12 },
});
