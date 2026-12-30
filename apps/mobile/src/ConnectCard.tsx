import { CompanionError, type CompanionClient } from "@opendual/companion-client";
import { connectionKey } from "@opendual/conversation";
import type { CatalogApp } from "@opendual/protocol/app-catalog";
import type { PhoneCounterpart } from "@opendual/protocol/companion";
import type { AppConnectionState, Connectable } from "@opendual/protocol/connect";
import { Check } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Linking, Text, View } from "react-native";
import { Button } from "./components";
import { fonts, useTheme } from "./theme";

const POLL_MS = 3000;
/** Composio drops a sign-in that is not finished in ten minutes. */
const GIVE_UP_MS = 600_000;

/** What a bot offered to connect. An app is signed in to right here; a server needs a token, which stays on the computer. */
export function ConnectCard({ client, bot, offers }: { client: CompanionClient; bot: PhoneCounterpart; offers: readonly Connectable[] }) {
  const { tokens } = useTheme();
  return (
    <View style={{ borderColor: tokens.line, borderWidth: 1, borderRadius: 12, backgroundColor: tokens.surface }}>
      {offers.map((item, index) => (
        <View key={connectionKey(item)} style={{ borderTopColor: tokens.line, borderTopWidth: index ? 1 : 0 }}>
          {item.kind === "app" ? <ConnectApp client={client} bot={bot} app={item.app} />
            : <Row name={item.server.title} detail={`${item.server.about}. To connect it, open this chat in OpenDual on your computer.`} />}
        </View>
      ))}
    </View>
  );
}

function Row({ name, detail, problem, children }: { name: string; detail: string; problem?: string; children?: ReactNode }) {
  const { tokens } = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12 }}>
      <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
        <Text style={{ color: tokens.text, fontSize: 15, fontFamily: fonts.semiBold }}>{name}</Text>
        <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>{detail}</Text>
        {problem ? <Text style={{ color: tokens.warn, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>{problem}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function ConnectApp({ client, bot, app }: { client: CompanionClient; bot: PhoneCounterpart; app: CatalogApp }) {
  const { tokens } = useTheme();
  const [found, setFound] = useState<AppConnectionState>();
  /** The computer has an OpenDual from before phones could connect apps. */
  const [older, setOlder] = useState(false);
  const [problem, setProblem] = useState("");
  const [opening, setOpening] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const shown = useRef(true);

  async function check(quiet = false) {
    try {
      const state = await client.call({ op: "appConnection", app: app.slug, counterpartId: bot.id });
      if (!shown.current) return;
      setFound(state);
      setProblem("");
      if (state.state === "connected") setWaiting(false);
    } catch (error) {
      if (!shown.current) return;
      if (error instanceof CompanionError && error.status === 400) setOlder(true);
      else if (!quiet) setProblem(said(error, "Could not check this app."));
    }
  }

  useEffect(() => {
    shown.current = true;
    void check();
    // The owner comes back from the browser, or from connecting it at the computer.
    const state = AppState.addEventListener("change", (next) => { if (next === "active") void check(true); });
    return () => { shown.current = false; state.remove(); };
    // check reads only stable values: the client, the bot and the app.
  }, [client, bot.id, app.slug]);

  useEffect(() => {
    if (!waiting) return;
    const poll = setInterval(() => void check(true), POLL_MS);
    const stop = setTimeout(() => setWaiting(false), GIVE_UP_MS);
    return () => { clearInterval(poll); clearTimeout(stop); };
  }, [waiting]);

  async function connect() {
    setOpening(true);
    setProblem("");
    try {
      const { url } = await client.call({ op: "connectApp", app: app.slug });
      await Linking.openURL(url);
      if (shown.current) setWaiting(true);
    } catch (error) {
      if (shown.current) setProblem(said(error, "Could not open the sign-in page."));
    } finally {
      if (shown.current) setOpening(false);
    }
  }

  const state = found?.state;
  const detail = older ? "To connect it, open this chat in OpenDual on your computer."
    : state === "no-key" ? "Apps need a one-time setup first. On your computer, open Settings → Apps."
      : state === "connected" ? found!.usable ? app.about : `To let ${bot.name} use it, open this chat in OpenDual on your computer.`
        : waiting ? "Finish signing in in your browser" : state === "expired" ? "Your sign-in expired" : !found && !problem ? "Checking" : app.about;
  const action = waiting ? "Open again" : state === "expired" ? "Sign in again" : "Connect";
  return (
    <Row name={app.name} detail={detail} problem={problem}>
      {older || state === "no-key" ? null : state === "connected" ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Check size={16} color={tokens.success} />
          <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.medium }}>Connected</Text>
        </View>
      ) : found ? <Button label={action} accessibilityLabel={`${action}: ${app.name}`} loading={opening} onPress={() => void connect()} />
        : problem ? <Button label="Try again" accessibilityLabel={`Try again: ${app.name}`} variant="secondary" onPress={() => { setProblem(""); void check(); }} /> : null}
    </Row>
  );
}

/** A lost answer changed nothing here, so it is only ever worth trying again. */
const said = (error: unknown, otherwise: string) => error instanceof CompanionError && !error.outcomeUnknown ? error.message : `${otherwise} Try again.`;
