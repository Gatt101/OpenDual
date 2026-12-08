import { CompanionError, UNPAIRED_CLOSE, type CompanionClient } from "@opendual/companion-client";
import {
  approvalInput, automatedRequest, describeEvent, emptyThread, mergeThread, receiveEvent, recordApproval, recordRun, words, type Thread,
} from "@opendual/conversation";
import type { Approval, ApprovalDecision, Conversation, Run } from "@opendual/protocol";
import { useEffect, useRef, useState } from "react";
import {
  AppState, BackHandler, FlatList, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, shared } from "./theme";

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** A failed call, said plainly. A request that may have worked is never presented as a plain failure. */
function explain(error: unknown, action: string): string {
  if (error instanceof CompanionError && error.outcomeUnknown) return `${error.message} The conversation has been refreshed.`;
  return error instanceof Error ? error.message : `Could not ${action}.`;
}

export function ChatScreen({ client, conversation, onBack, onUnpaired }: {
  client: CompanionClient;
  conversation: Conversation;
  onBack: () => void;
  onUnpaired: () => Promise<void>;
}) {
  const id = conversation.id;
  const insets = useSafeAreaInsets();
  const [thread, setThread] = useState<Thread>(() => emptyThread(id));
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [live, setLive] = useState(false);
  const [problem, setProblem] = useState("");
  const [unpaired, setUnpaired] = useState(false);
  const [timeline, setTimeline] = useState(false);
  const cursor = useRef(0);
  const unpairedRef = useRef(false);
  const list = useRef<FlatList<Run>>(null);

  const load = async () => {
    try {
      const snapshot = await client.call({ op: "conversation", conversationId: id });
      setThread((state) => mergeThread(state, id, snapshot));
      if (!unpairedRef.current) setProblem("");
    } catch (error) {
      if (error instanceof CompanionError && error.status === 401) {
        unpairedRef.current = true;
        setUnpaired(true);
      }
      setProblem(explain(error, "load the conversation"));
    }
  };

  // The live stream: replayed from the start once, then resumed from the last event seen after any drop.
  useEffect(() => {
    let alive = true;
    let close: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let delay = 2000;
    const connect = () => {
      if (unpairedRef.current) return;
      close = client.stream(id, cursor.current, {
        onOpen: () => {
          delay = 2000;
          setLive(true);
        },
        onEvent: (event) => {
          cursor.current = Math.max(cursor.current, event.seq);
          setThread((state) => receiveEvent(state, event));
          if (event.data.type === "run.updated" && event.data.run.status !== "running") {
            clearTimeout(refresh);
            refresh = setTimeout(() => { void load(); }, 120);
          }
        },
        onClose: (code) => {
          setLive(false);
          close = undefined;
          if (!alive) return;
          if (code === UNPAIRED_CLOSE) {
            unpairedRef.current = true;
            setUnpaired(true);
            setProblem("This phone is no longer paired with OpenDual on the computer.");
            return;
          }
          retry = setTimeout(connect, delay);
          delay = Math.min(delay * 2, 30_000);
        },
      });
    };
    void load();
    connect();
    // Android stops background sockets anyway; reconnect when the app comes back.
    const state = AppState.addEventListener("change", (next) => {
      if (next === "active" && !close && alive && !unpairedRef.current) {
        clearTimeout(retry);
        void load();
        connect();
      } else if (next !== "active") {
        clearTimeout(retry);
        close?.();
        close = undefined;
        setLive(false);
      }
    });
    return () => {
      alive = false;
      clearTimeout(retry);
      clearTimeout(refresh);
      close?.();
      state.remove();
    };
    // load reads only stable values: client and id.
  }, [client, id]);

  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (timeline) setTimeline(false);
      else onBack();
      return true;
    });
    return () => back.remove();
  }, [onBack, timeline]);

  async function send() {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setProblem("");
    try {
      const run = await client.call({ op: "send", conversationId: id, text });
      setDraft("");
      setThread((state) => recordRun(state, run));
    } catch (error) {
      setProblem(explain(error, "send the message"));
      // The draft stays: if the message did go through, the refreshed conversation shows it.
      if (error instanceof CompanionError && error.outcomeUnknown) await load();
    } finally {
      setSending(false);
    }
  }

  async function stop(run: Run) {
    try {
      const updated = await client.call({ op: "stop", runId: run.id });
      setThread((state) => recordRun(state, updated));
    } catch (error) {
      setProblem(explain(error, "stop the run"));
      await load();
    }
  }

  async function decide(approval: Approval, decision: ApprovalDecision) {
    try {
      const updated = await client.call({ op: "decide", approvalId: approval.id, decision });
      setThread((state) => recordApproval(state, updated));
    } catch (error) {
      await load();
      throw new Error(explain(error, "save the decision"));
    }
  }

  const runs = [...thread.runs].sort((a, b) => a.createdAt - b.createdAt);
  // Stop targets the typed request first; a real-time turn is short and ends on its own.
  const pick = (lane: Run["lane"], status: Run["status"]) => thread.runs.find((run) => run.lane === lane && run.status === status);
  const active = pick("normal", "running") ?? pick("normal", "queued") ?? pick("realtime", "running") ?? pick("realtime", "queued");
  const latest = runs.at(-1);

  return (
    <View style={shared.screen}>
      <View style={shared.header}>
        <Pressable onPress={onBack}><Text style={shared.headerAction}>‹ Back</Text></Pressable>
        <Text style={[shared.headerTitle, styles.title]} numberOfLines={1}>{conversation.title}</Text>
        <Pressable onPress={() => setTimeline(true)} disabled={!latest}><Text style={shared.headerAction}>Timeline</Text></Pressable>
      </View>
      <View style={styles.status}>
        <View style={[styles.dot, live && styles.dotLive]} />
        <Text style={shared.muted}>{live ? "Live" : "Connecting…"}</Text>
      </View>
      {problem ? (
        <View style={styles.banner}>
          <Text style={shared.error}>{problem}</Text>
          {unpaired && <Pressable onPress={() => void onUnpaired()}><Text style={styles.bannerAction}>Pair again</Text></Pressable>}
        </View>
      ) : null}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <FlatList
          ref={list}
          data={runs}
          keyExtractor={(run) => run.id}
          contentContainerStyle={styles.turns}
          onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
          ListEmptyComponent={<Text style={[shared.muted, styles.empty]}>Ask OpenDual anything. Actions that need your approval appear here.</Text>}
          renderItem={({ item: run }) => <Turn run={run} thread={thread} decide={decide} />}
        />
        <View style={[styles.composer, { paddingBottom: 10 + insets.bottom }]}>
          <TextInput
            style={[shared.input, styles.input]} value={draft} onChangeText={setDraft} placeholder="Message OpenDual…"
            placeholderTextColor={colors.muted} multiline maxLength={16_000} editable={!unpaired}
          />
          <View style={styles.actions}>
            {active && <Pressable style={shared.buttonLine} onPress={() => void stop(active)}><Text style={shared.buttonLineText}>Stop</Text></Pressable>}
            <Pressable style={[shared.button, (!draft.trim() || sending || unpaired) && styles.disabled]} disabled={!draft.trim() || sending || unpaired} onPress={() => void send()}>
              <Text style={shared.buttonText}>{sending ? "Sending…" : "Send"}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
      <Modal visible={timeline} animationType="slide" onRequestClose={() => setTimeline(false)}>
        {latest && <Timeline run={latest} thread={thread} close={() => setTimeline(false)} />}
      </Modal>
    </View>
  );
}

/** One request and everything that came of it: the message, approvals, the answer or its live draft, the outcome. */
function Turn({ run, thread, decide }: { run: Run; thread: Thread; decide: (approval: Approval, decision: ApprovalDecision) => Promise<void> }) {
  const messages = thread.messages.filter((message) => message.runId === run.id);
  const saved = messages.filter(({ role }) => role === "assistant");
  const live = run.status !== "finished" ? thread.drafts[run.id] : undefined;
  const answers = live ? [] : saved.map((message) => message.text);
  const partial = live ?? (!saved.length ? thread.drafts[run.id] : undefined);
  const approvals = thread.approvals.filter((approval) => approval.runId === run.id);
  const waiting = approvals.some((approval) => approval.status === "pending");
  return (
    <View style={styles.turn}>
      {messages.filter(({ role }) => role === "user").map((message) => {
        const automated = automatedRequest(run.origin, message.text);
        return automated
          ? <Text key={message.id} style={styles.turnStatus}>{automated}</Text>
          : <View key={message.id} style={[styles.bubble, styles.user]}><Text style={styles.userText}>{message.text}</Text></View>;
      })}
      {approvals.map((approval) => <ApprovalCard key={approval.id} approval={approval} decide={decide} />)}
      {[...answers, ...(partial ? [partial] : [])].map((text, index) => (
        <View key={index} style={[styles.bubble, styles.agent]}><Text style={styles.agentText}>{text}</Text></View>
      ))}
      {run.status === "queued" && <Text style={styles.turnStatus}>Queued</Text>}
      {run.status === "running" && !partial && !waiting && <Text style={styles.turnStatus}>Working…</Text>}
      {run.status === "finished" && run.outcome !== "done" && (
        <Text style={styles.turnStatus}>{words(run.outcome ?? "Finished")}{run.error ? ` · ${run.error}` : ""}</Text>
      )}
    </View>
  );
}

function ApprovalCard({ approval, decide }: { approval: Approval; decide: (approval: Approval, decision: ApprovalDecision) => Promise<void> }) {
  const pending = approval.status === "pending";
  const [now, setNow] = useState(Date.now);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending]);
  const seconds = Math.max(0, Math.ceil((approval.expiresAt - now) / 1000));
  async function answer(decision: ApprovalDecision) {
    setSaving(true);
    setProblem("");
    try {
      await decide(approval, decision);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The decision could not be saved.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <View style={[styles.approval, pending && styles.approvalPending]}>
      <View style={styles.approvalHead}>
        <Text style={styles.approvalKind}>{pending ? "Approval requested" : words(approval.status)}</Text>
        <Text style={styles.tag}>{words(approval.actionClass)}</Text>
      </View>
      <Text style={styles.approvalTool}>{words(approval.tool)}</Text>
      <Text style={styles.code}>{approvalInput(approval.input)}</Text>
      {pending && (
        <View style={styles.approvalActions}>
          <Text style={shared.muted}>{seconds ? `Expires in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : "Expiring"}</Text>
          <Pressable style={shared.buttonLine} disabled={saving || !seconds} onPress={() => void answer("reject")}>
            <Text style={shared.buttonLineText}>Reject</Text>
          </Pressable>
          <Pressable style={[shared.button, styles.approve]} disabled={saving || !seconds} onPress={() => void answer("approve")}>
            <Text style={[shared.buttonText, styles.approveText]}>Approve</Text>
          </Pressable>
        </View>
      )}
      {problem ? <Text style={shared.error}>{problem}</Text> : null}
    </View>
  );
}

function Timeline({ run, thread, close }: { run: Run; thread: Thread; close: () => void }) {
  const rows = thread.events.flatMap((event) => {
    if (event.runId !== run.id) return [];
    const line = describeEvent(event);
    return line ? [{ ...line, seq: event.seq, at: event.at }] : [];
  });
  return (
    <View style={shared.screen}>
      <View style={shared.header}>
        <Text style={shared.headerTitle}>Run timeline</Text>
        <Pressable onPress={close}><Text style={shared.headerAction}>Done</Text></Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.timeline}>
        <Text style={styles.timelineSummary}>Latest run · {words(run.outcome ?? run.status)}</Text>
        {rows.length ? rows.map((row) => (
          <View key={row.seq} style={styles.timelineRow}>
            <View style={[styles.dot, row.tone === "good" && styles.dotLive, row.tone === "warn" && styles.dotWarn]} />
            <View style={{ flex: 1 }}>
              <Text style={styles.timelineTitle}>{row.title}</Text>
              {row.detail ? <Text style={shared.muted}>{row.detail}</Text> : null}
              <Text style={shared.muted}>{timeFormat.format(row.at)}</Text>
            </View>
          </View>
        )) : <Text style={shared.muted}>Tool calls, decisions and outcomes appear here as the run progresses.</Text>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { flex: 1, textAlign: "center", marginHorizontal: 8, fontSize: 16 },
  status: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingVertical: 6, backgroundColor: colors.surface },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.line },
  dotLive: { backgroundColor: "#6fb43a" },
  dotWarn: { backgroundColor: colors.warn },
  banner: { padding: 14, gap: 6, backgroundColor: colors.surface, borderBottomColor: colors.line, borderBottomWidth: 1 },
  bannerAction: { color: colors.ink, fontWeight: "700", textDecorationLine: "underline" },
  turns: { padding: 14, gap: 14 },
  empty: { padding: 10 },
  turn: { gap: 8 },
  bubble: { borderRadius: 12, paddingHorizontal: 13, paddingVertical: 10, maxWidth: "88%" },
  user: { alignSelf: "flex-end", backgroundColor: colors.rail },
  userText: { color: colors.railInk, fontSize: 16, lineHeight: 22 },
  agent: { alignSelf: "flex-start", backgroundColor: "#fff", borderColor: colors.line, borderWidth: 1 },
  agentText: { color: colors.ink, fontSize: 16, lineHeight: 22 },
  turnStatus: { color: colors.muted, fontSize: 13, fontStyle: "italic" },
  approval: { borderColor: colors.line, borderWidth: 1, borderRadius: 12, padding: 12, gap: 6, backgroundColor: colors.surface },
  approvalPending: { borderColor: "#9fc35d", backgroundColor: "#f4f9e8" },
  approvalHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  approvalKind: { color: colors.muted, fontSize: 12, fontWeight: "700", textTransform: "uppercase" },
  tag: { color: colors.greenInk, backgroundColor: colors.green, fontSize: 12, fontWeight: "700", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, overflow: "hidden" },
  approvalTool: { color: colors.ink, fontSize: 17, fontWeight: "700" },
  code: { fontFamily: "monospace", fontSize: 13, color: colors.ink, backgroundColor: "#fff", borderRadius: 6, padding: 8 },
  approvalActions: { flexDirection: "row", alignItems: "center", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" },
  approve: { backgroundColor: colors.green },
  approveText: { color: colors.greenInk },
  composer: { borderTopColor: colors.line, borderTopWidth: 1, paddingHorizontal: 12, paddingTop: 10, gap: 8, backgroundColor: colors.paper },
  input: { maxHeight: 140 },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  disabled: { opacity: 0.5 },
  timeline: { padding: 16, gap: 14 },
  timelineSummary: { color: colors.ink, fontSize: 15, fontWeight: "700" },
  timelineRow: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  timelineTitle: { color: colors.ink, fontSize: 15, fontWeight: "600" },
});
