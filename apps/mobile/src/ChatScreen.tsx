import { CompanionError, UNPAIRED_CLOSE, type CompanionClient } from "@opendual/companion-client";
import {
  ALLOW_ALL_NOTE, approvalAsk, approvalFields, approvalInput, approvalPreview, approvalRecord, approvalTitle, askedTeam, automatedRequest, canContinue, connectionKey, CONTINUE_TEXT, emptyThread, endingText, foldReply, groupSteps, isSettled, keepLimits, mergeThread, offeredConnections, proposalFacts, receiveEvent, recordApproval, recordRun, teamStates, timeLeft, usageLow, usageRows, wholeReply, words, workSteps, type Thread,
} from "@opendual/conversation";
import { counterpartProposalSchema, PROPOSE_COUNTERPART, type Approval, type ApprovalDecision, type Attachment, type Conversation, type Run, type ServiceUsage, type TeamPart } from "@opendual/protocol";
import type { PhoneCounterpart } from "@opendual/protocol/companion";
import * as Clipboard from "expo-clipboard";
import { ArrowLeft, ArrowUp, Check, ChevronDown, ChevronUp, Copy, FileText, Gauge, History, Image as ImageIcon, Plus, Square, X } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator, AppState, BackHandler, FlatList, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { attachmentRefusal, attachmentsChars, pickImageAttachment, pickTextAttachment } from "./attachments";
import { Avatar } from "./Avatar";
import { ChatModel } from "./ChatModel";
import { Banner, BottomSheet, Button, EmptyState } from "./components";
import { Markdown } from "./markdown";
import { fonts, useTheme } from "./theme";
import { WorkSteps } from "./WorkSteps";

/** A failed call, said plainly. A request that may have worked is never presented as a plain failure. */
function explain(error: unknown, action: string): string {
  if (error instanceof CompanionError && error.outcomeUnknown) return `${error.message} The conversation has been refreshed.`;
  return error instanceof Error ? error.message : `Could not ${action}.`;
}

export function ChatScreen({ client, conversation, counterpart, firstDraft = "", firstAttachments = [], onBack, onUnpaired, onPart, onUnsent }: {
  client: CompanionClient;
  conversation: Pick<Conversation, "id" | "title">;
  counterpart: PhoneCounterpart;
  /** A message to start with, for the owner to read and send. */
  firstDraft?: string;
  firstAttachments?: Attachment[];
  onBack: () => void;
  onUnpaired: () => Promise<void>;
  /** Opens the chat where another bot does its part, handing over what is not sent yet. */
  onPart?: (part: TeamPart, unsent: { draft: string; attachments: Attachment[] }) => void;
  /** Told what is written but not sent, as it changes. */
  onUnsent?: (unsent: { draft: string; attachments: Attachment[] }) => void;
}) {
  const { tokens } = useTheme();
  const id = conversation.id;
  const insets = useSafeAreaInsets();
  const [thread, setThread] = useState<Thread>(() => emptyThread(id));
  const [draft, setDraft] = useState(firstDraft);
  const [sending, setSending] = useState(false);
  const [live, setLive] = useState(false);
  const [everLive, setEverLive] = useState(false);
  const [problem, setProblem] = useState("");
  const [unpaired, setUnpaired] = useState(false);
  const [timeline, setTimeline] = useState(false);
  /** What the owner has attached to the message being written, and why the last pick was refused. */
  const [attachments, setAttachments] = useState<Attachment[]>(firstAttachments);
  const [attachProblem, setAttachProblem] = useState("");
  const [attaching, setAttaching] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [modelChanges, setModelChanges] = useState(0);
  const cursor = useRef(0);
  const unpairedRef = useRef(false);
  const list = useRef<FlatList<Run>>(null);
  /** Whether the end of the chat is in view, and so stays in view. Scrolling up to read stops it. */
  const following = useRef(true);
  const scrolledTo = useRef(0);
  const dragging = useRef(false);

  useEffect(() => { onUnsent?.({ draft, attachments }); });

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
          setEverLive(true);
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

  /** Reads the file or picture the owner picked and adds it to the message, or says why it cannot be attached. */
  async function attach(pick: () => Promise<Attachment | null>) {
    setSheet(false);
    if (attaching) return;
    setAttachProblem("");
    setAttaching(true);
    try {
      const attachment = await pick();
      if (!attachment) return;
      const refusal = attachmentRefusal(attachments, attachment);
      if (refusal) setAttachProblem(refusal);
      else setAttachments((current) => [...current, attachment]);
    } catch (error) {
      setAttachProblem(error instanceof Error ? error.message : "That file could not be attached.");
    } finally {
      setAttaching(false);
    }
  }

  function removeAttachment(index: number) {
    setAttachments((current) => current.filter((_, at) => at !== index));
    setAttachProblem("");
  }

  async function send() {
    const text = draft.trim();
    if ((!text && !attachments.length) || sending) return;
    following.current = true;
    setSending(true);
    setProblem("");
    setAttachProblem("");
    try {
      const run = await client.call({ op: "send", conversationId: id, text, attachments });
      setDraft("");
      setAttachments([]);
      setThread((state) => recordRun(state, run));
    } catch (error) {
      setProblem(explain(error, "send the message"));
      // The draft and the attachments stay: nothing the owner chose is lost, and if the message did go through,
      // the refreshed conversation shows it.
      if (error instanceof CompanionError && error.outcomeUnknown) await load();
    } finally {
      setSending(false);
    }
  }

  async function resume() {
    if (sending) return;
    setSending(true);
    setProblem("");
    try {
      const run = await client.call({ op: "send", conversationId: id, text: CONTINUE_TEXT, attachments: [] });
      setThread((state) => recordRun(state, run));
    } catch (error) {
      setProblem(explain(error, "continue the task"));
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
  const unreachable = problem.includes("Cannot reach OpenDual");
  const statusText = unpaired ? "Not paired" : live ? "Live" : unreachable ? "Couldn’t reach OpenDual" : everLive ? "Reconnecting…" : "Connecting…";
  const cannotSend = (!draft.trim() && !attachments.length) || sending || unpaired;
  const round = { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" } as const;
  const follow = () => { if (following.current && !dragging.current) list.current?.scrollToEnd({ animated: false }); };

  return (
    <View style={{ flex: 1, backgroundColor: tokens.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", minHeight: 56, paddingHorizontal: 4, backgroundColor: tokens.bgRail, borderBottomColor: tokens.line, borderBottomWidth: 1 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to chats" onPress={onBack} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
          <ArrowLeft size={22} color={tokens.text} />
        </Pressable>
        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 9, minWidth: 0 }}>
          <Avatar profile={counterpart} size={34} state={!active ? "idle" : thread.approvals.some(({ status }) => status === "pending") ? "waiting" : "working"} pleased={latest?.outcome === "done"} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: tokens.text, fontSize: 16, fontFamily: fonts.bold }} numberOfLines={1}>{counterpart.name}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: live ? tokens.live : unreachable ? tokens.warn : tokens.lineStrong }} />
              <Text style={{ flexShrink: 1, color: tokens.text2, fontSize: 12, fontFamily: fonts.sans }} numberOfLines={1}>{statusText} · {conversation.title}</Text>
            </View>
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Activity" onPress={() => setTimeline(true)} disabled={!latest}
          style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center", opacity: latest ? 1 : 0.4 }}>
          <History size={21} color={tokens.text} />
        </Pressable>
      </View>
      {problem ? (
        <Banner tone={unpaired || unreachable ? "error" : "warn"} text={problem}
          actionLabel={unpaired ? "Pair again" : undefined} onAction={unpaired ? () => void onUnpaired() : undefined} />
      ) : null}
      {/* On Android the whole app already ends above the keyboard (App.tsx). */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <FlatList
          ref={list}
          data={runs}
          keyExtractor={(run) => run.id}
          contentContainerStyle={{ padding: 16, gap: 24, paddingBottom: 16 }}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={follow}
          onLayout={follow}
          scrollEventThrottle={32}
          onScrollBeginDrag={() => { dragging.current = true; }}
          onScrollEndDrag={() => { dragging.current = false; }}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            // A smaller list, as when the keyboard opens, moves nothing: only going up means the owner is reading.
            if (contentSize.height - contentOffset.y - layoutMeasurement.height < 100) following.current = true;
            else if (contentOffset.y < scrolledTo.current) following.current = false;
            scrolledTo.current = contentOffset.y;
          }}
          ListEmptyComponent={<EmptyState title={`Ask ${counterpart.name} anything`} body="What needs your approval shows up here, in the chat." />}
          renderItem={({ item: run }) => <Turn run={run} thread={thread} name={counterpart.name} decide={decide} team={<TeamCard client={client} runId={run.id} live={run.status !== "finished"} onPart={onPart && ((part) => onPart(part, { draft, attachments }))} />}
            resume={run.id === latest?.id && !active && !counterpart.paused && canContinue(thread, run) ? () => void resume() : undefined} resuming={sending} />}
        />
        <View style={{ paddingHorizontal: 12, paddingTop: 6, backgroundColor: tokens.bg, paddingBottom: 10 + insets.bottom }}>
          {attaching ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 8 }} accessibilityLiveRegion="polite">
              <ActivityIndicator size="small" color={tokens.text2} />
              <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans }}>Preparing the attachment…</Text>
            </View>
          ) : null}
          {attachProblem ? (
            <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ paddingBottom: 8 }}>
              <Text style={{ color: tokens.warn, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>{attachProblem}</Text>
            </View>
          ) : null}
          {attachments.length ? (
            <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingBottom: 8 }}
              accessibilityLabel={`${attachments.length} attached, ${attachmentsChars(attachments)} characters in total`}>
              {attachments.map((attachment, index) => (
                <View key={`${attachment.name}:${index}`} style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: 240, borderColor: tokens.lineStrong, borderWidth: 1, borderRadius: 20, paddingStart: 12 }}>
                  {attachment.kind === "text" ? <FileText size={15} color={tokens.text2} /> : <ImageIcon size={15} color={tokens.text2} />}
                  <Text numberOfLines={1} style={{ color: tokens.text, fontSize: 13, fontFamily: fonts.sans, flexShrink: 1 }}>{attachment.name}</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${attachment.name}`} onPress={() => removeAttachment(index)}
                    style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
                    <X size={16} color={tokens.text2} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}
          <View style={{ borderColor: tokens.lineStrong, borderWidth: 1, borderRadius: 20, backgroundColor: tokens.field }}>
            <TextInput
              accessibilityLabel={`Message ${counterpart.name}`} style={{ minHeight: 48, maxHeight: 140, paddingHorizontal: 16, paddingTop: 13, paddingBottom: 6, fontSize: 16, lineHeight: 22, fontFamily: fonts.sans, color: tokens.text, textAlignVertical: "top" }}
              value={draft} onChangeText={setDraft} placeholder={`Message ${counterpart.name}…`}
              placeholderTextColor={tokens.text3} multiline maxLength={16_000} editable={!unpaired}
            />
            <View style={{ flexDirection: "row", alignItems: "center", paddingRight: 4, paddingBottom: 2 }}>
              <Pressable accessibilityRole="button" accessibilityLabel="Add attachment" accessibilityState={{ disabled: attaching || unpaired }}
                disabled={attaching || unpaired} onPress={() => setSheet(true)}
                style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center", opacity: attaching || unpaired ? 0.45 : 1 }}>
                <Plus size={20} color={tokens.text2} />
              </Pressable>
              <View style={{ flex: 1, flexDirection: "row", alignItems: "center" }}>
                <ChatModel client={client} conversationId={id} name={counterpart.name} changed={() => setModelChanges((count) => count + 1)} />
                {!unpaired && <ChatUsage key={`${id}:${modelChanges}`} client={client} conversationId={id} again={active?.id} />}
              </View>
              {active ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Stop run" onPress={() => void stop(active)} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
                  <View style={[round, { borderColor: tokens.lineStrong, borderWidth: 1 }]}><Square size={14} color={tokens.text} fill={tokens.text} /></View>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" accessibilityLabel="Send message" accessibilityState={{ disabled: cannotSend }}
                disabled={cannotSend} onPress={() => void send()} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
                <View style={[round, { backgroundColor: cannotSend && !sending ? tokens.raised : tokens.primary }]}>
                  {sending ? <ActivityIndicator size="small" color={tokens.onPrimary} /> : <ArrowUp size={20} color={cannotSend ? tokens.text3 : tokens.onPrimary} />}
                </View>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
      <BottomSheet visible={sheet} title="Add an attachment" onClose={() => setSheet(false)}>
        <Button label="Text file" variant="secondary" onPress={() => void attach(pickTextAttachment)} />
        <Button label="Picture" variant="secondary" onPress={() => void attach(pickImageAttachment)} />
        <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>
          Up to 4 files a message. Large files are better sent from your computer.
        </Text>
      </BottomSheet>
      <Modal visible={timeline} animationType="slide" onRequestClose={() => setTimeline(false)}>
        {latest && <Timeline run={latest} thread={thread} close={() => setTimeline(false)} />}
      </Modal>
    </View>
  );
}

function CopyButton({ text }: { text: string }) {
  const { tokens } = useTheme();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={copied ? "Copied" : "Copy message"}
      onPress={() => { void Clipboard.setStringAsync(text).then(() => setCopied(true)).catch(() => undefined); }}
      style={{ minHeight: 48, minWidth: 48, flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start" }}>
      {copied ? <Check size={15} color={tokens.success} /> : <Copy size={15} color={tokens.text3} />}
      <Text style={{ color: copied ? tokens.success : tokens.text3, fontSize: 13, fontFamily: fonts.sans }}>{copied ? "Copied" : "Copy"}</Text>
    </Pressable>
  );
}

/** One attached text file: its name, and its contents to read when asked for. */
function TextAttachment({ attachment }: { attachment: Extract<Attachment, { kind: "text" }> }) {
  const { tokens } = useTheme();
  const [shown, setShown] = useState(false);
  return (
    <View style={{ gap: 4, alignSelf: "flex-end", maxWidth: "100%" }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${shown ? "Hide" : "Show"} ${attachment.name}`} accessibilityState={{ expanded: shown }}
        onPress={() => setShown(!shown)} style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10 }}>
        <FileText size={16} color={tokens.text2} />
        <Text numberOfLines={1} style={{ color: tokens.text, fontSize: 14, fontFamily: fonts.semiBold, flexShrink: 1 }}>{attachment.name}</Text>
        <Text style={{ color: tokens.accentInk, fontSize: 13, fontFamily: fonts.bold }}>{shown ? "Hide" : "Show"}</Text>
      </Pressable>
      {shown ? (
        <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled>
          <Text style={{ fontFamily: fonts.mono, fontSize: 12, lineHeight: 18, color: tokens.text, backgroundColor: tokens.code, borderRadius: 6, padding: 8 }}>{attachment.text}</Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

/** What the owner attached to a message they sent: files to read, pictures to look at. */
function UserAttachments({ attachments }: { attachments: readonly Attachment[] }) {
  const { tokens } = useTheme();
  return (
    <View style={{ gap: 8, alignItems: "flex-end" }}>
      {attachments.map((attachment, index) => attachment.kind === "text"
        ? <TextAttachment key={`${attachment.name}:${index}`} attachment={attachment} />
        : (
          <Image key={`${attachment.name}:${index}`} accessible accessibilityLabel={attachment.name}
            source={{ uri: `data:${attachment.mediaType};base64,${attachment.data}` }}
            style={{ width: 220, height: 220, borderRadius: 10, borderColor: tokens.line, borderWidth: 1 }} resizeMode="contain" />
        ))}
    </View>
  );
}

/** A button that opens what is left of the AI service this chat uses. `again` changes when it is worth another look. */
function ChatUsage({ client, conversationId, again }: { client: CompanionClient; conversationId: string; again: string | undefined }) {
  const { tokens } = useTheme();
  const [usage, setUsage] = useState<ServiceUsage>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let current = true;
    // One that fails, or a computer too old to be asked about one chat, leaves it as it was. The Usage page says why.
    void client.call({ op: "usage", conversationId }).then(([found]) => { if (current && found) setUsage((last) => keepLimits(last, found, Date.now())); }).catch(() => {});
    return () => { current = false; };
  }, [client, conversationId, again]);
  if (!usage) return null;
  const low = usageLow(usage);
  const words = { color: tokens.text, fontSize: 15, fontFamily: fonts.medium };
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={low ? "Usage in this chat, running low" : "Usage in this chat"} onPress={() => setOpen(true)}
      style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
      <Gauge size={18} color={low ? tokens.warn : tokens.text2} />
    </Pressable>
    <BottomSheet visible={open} title={usage.name} onClose={() => setOpen(false)}>
      {usageRows(usage, Date.now()).map(({ label, value, note }, index) => <View key={index} accessible accessibilityLabel={`${label}: ${value}. ${note ?? ""}`}
        style={{ flexDirection: "row", justifyContent: "space-between", gap: 12, minHeight: 48, alignItems: "center" }}>
        <View style={{ flexShrink: 1 }}>
          <Text style={words}>{label}</Text>
          {note ? <Text style={{ color: tokens.text2, fontSize: 13, lineHeight: 19, fontFamily: fonts.sans }}>{note}</Text> : null}
        </View>
        <Text style={words}>{value}</Text>
      </View>)}
    </BottomSheet>
  </>;
}

/** Up to this many finished parts are listed; more fold into one line. */
const FOLDED_PARTS = 3;

/** Who does what in a request that was shared out. Each part opens the chat it is done in, where its questions are. */
function TeamCard({ client, runId, live, onPart }: { client: CompanionClient; runId: string; live: boolean; onPart?: (part: TeamPart) => void }) {
  const { tokens } = useTheme();
  const [parts, setParts] = useState<TeamPart[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let current = true;
    // A read that fails leaves the last known state; the next one, a moment later, puts it right.
    const read = () => void client.call({ op: "team", runId }).then((found) => { if (current) setParts(found); }).catch(() => {});
    read();
    const timer = live ? setInterval(read, 4_000) : undefined;
    return () => { current = false; clearInterval(timer); };
  }, [client, runId, live]);
  if (!parts.length) return null;
  const asks = parts.filter(({ state }) => state === "waiting" || state === "failed");
  // Many finished parts fold into one line. One that needs the owner never does.
  const folds = !live && parts.length > FOLDED_PARTS;
  const shown = folds && !open ? asks : parts;
  const done = parts.filter(({ state }) => state === "done").length;
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View style={{ borderColor: tokens.line, borderWidth: 1, borderRadius: 12, backgroundColor: tokens.surface, overflow: "hidden" }}>
      {parts.length > 1 && <Pressable accessibilityRole={folds ? "button" : undefined} accessibilityState={folds ? { expanded: open } : undefined}
        accessibilityLabel={`${parts.length} bots on this. ${done} done`} disabled={!folds} onPress={() => setOpen(!open)}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: folds ? 48 : 40, paddingHorizontal: 12 }}>
        <Text style={{ flex: 1, color: tokens.text, fontSize: 14, fontFamily: fonts.semiBold }}>{parts.length} bots on this</Text>
        <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans }}>{done === parts.length ? "All done" : `${done} of ${parts.length} done`}</Text>
        {folds && <Chevron size={16} color={tokens.text3} />}
      </Pressable>}
      {shown.map((part, index) => {
        const attention = part.state === "waiting" || part.state === "failed";
        return (
          <Pressable key={part.runId} accessibilityRole="button" accessibilityLabel={`${part.name}: ${part.title}. ${teamStates[part.state]}`} disabled={!onPart} onPress={() => onPart?.(part)}
            style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52, paddingHorizontal: 12, paddingVertical: 6, borderTopColor: tokens.line, borderTopWidth: index || parts.length > 1 ? 1 : 0, backgroundColor: pressed ? tokens.raised : "transparent" })}>
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={{ color: tokens.text, fontSize: 14, lineHeight: 20, fontFamily: fonts.medium }}>{part.name}</Text>
              <Text numberOfLines={1} style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>{part.title}</Text>
            </View>
            {part.state === "done" ? <Check size={16} color={tokens.success} />
              : <Text style={{ color: attention ? tokens.warn : tokens.text2, fontSize: 13, fontFamily: fonts.medium }}>{teamStates[part.state]}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}

/** One request and everything that came of it: the message, approvals, the answer or its live draft, the outcome. */
function Turn({ run, thread, name, decide, team, resume, resuming }: {
  run: Run; thread: Thread; name: string; decide: (approval: Approval, decision: ApprovalDecision) => Promise<void>;
  /** Who does what, shown when it gave parts to other bots. */
  team: ReactNode;
  /** Tells it to go on with unfinished work. */
  resume?: () => void; resuming: boolean;
}) {
  const { tokens } = useTheme();
  const messages = thread.messages.filter((message) => message.runId === run.id);
  // The notes it wrote on the way go in with its steps, when there are steps to open.
  const folded = run.outcome === "done" && workSteps(thread.events, run.id).length ? foldReply(messages, run.id) : undefined;
  const saved = (folded?.answer ?? wholeReply(messages, run.id))?.text;
  const live = run.status !== "finished" ? thread.drafts[run.id] : undefined;
  const reply = live ?? saved ?? thread.drafts[run.id];
  const approvals = thread.approvals.filter((approval) => approval.runId === run.id);
  const waiting = approvals.some((approval) => approval.status === "pending");
  const offers = offeredConnections(thread.events, run.id);
  return (
    <View style={{ gap: 8 }}>
      {messages.filter(({ role }) => role === "user").map((message) => {
        const automated = automatedRequest(run.origin, message.text);
        return automated
          ? <Text key={message.id} style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, fontStyle: "italic" }}>{automated}</Text>
          : (
            <View key={message.id} style={{ alignSelf: "flex-end", gap: 8, maxWidth: "88%" }}>
              {message.attachments?.length ? <UserAttachments attachments={message.attachments} /> : null}
              {message.text ? (
                <View style={{ backgroundColor: tokens.userBubble, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10 }}>
                  <Text style={{ color: tokens.text, fontSize: 16, fontFamily: fonts.sans, lineHeight: 22 }}>{message.text}</Text>
                </View>
              ) : null}
            </View>
          );
      })}
      <WorkSteps events={thread.events} runId={run.id} live={run.status === "running"} waiting={waiting} replying={Boolean(reply)}
        notes={folded?.notes.length ? <Markdown text={folded.notes.join("\n\n")} /> : undefined} />
      {askedTeam(thread.events, run.id) && team}
      {approvals.map((approval) => <ApprovalCard key={approval.id} approval={approval} name={name} decide={decide} />)}
      {reply ? (
        // The answer has the width of the screen to itself, as on the desktop. It can be copied once it is whole.
        <View style={{ gap: 2 }}>
          <Markdown text={reply} />
          {run.status === "finished" && <CopyButton text={reply} />}
        </View>
      ) : null}
      {offers.length > 0 && (
        <View style={{ borderColor: tokens.line, borderWidth: 1, borderRadius: 12, padding: 12, gap: 6, backgroundColor: tokens.surface }}>
          {offers.map((item) => {
            const { name: title, about } = item.kind === "app" ? item.app : { name: item.server.title, about: item.server.about };
            return <View key={connectionKey(item)}>
              <Text style={{ color: tokens.text, fontSize: 15, fontFamily: fonts.semiBold }}>{title}</Text>
              <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>{about}</Text>
            </View>;
          })}
          <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>To connect {offers.length === 1 ? "it" : "them"}, open this chat in OpenDual on your computer.</Text>
        </View>
      )}
      {run.status === "queued" && <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, fontStyle: "italic" }}>Queued</Text>}
      {run.status === "finished" && run.outcome !== "done" && (
        <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, fontStyle: "italic" }}>{endingText(run.outcome)}{run.error ? ` · ${run.error}` : ""}</Text>
      )}
      {resume && <Button label="Continue" variant="secondary" disabled={resuming} onPress={resume} />}
    </View>
  );
}

function proposedAccess(proposal: { files: string; web: boolean; apps: string[] }): string {
  return [
    ...proposal.apps,
    ...(proposal.files === "none" ? [] : ["read and save project files"]),
    ...(proposal.web ? ["the web"] : []),
  ].join(", ");
}

function ApprovalCard({ approval, name, decide }: { approval: Approval; name: string; decide: (approval: Approval, decision: ApprovalDecision) => Promise<void> }) {
  const { tokens } = useTheme();
  const pending = approval.status === "pending";
  const [now, setNow] = useState(Date.now);
  const [saving, setSaving] = useState(false);
  const [full, setFull] = useState(false);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState("");
  const preview = approvalPreview(approval);
  const title = approvalTitle(approval, name);
  const ask = approvalAsk(approval, name);
  const fields = approvalFields(approval);
  const proposal = approval.tool === PROPOSE_COUNTERPART ? counterpartProposalSchema.safeParse(approval.input).data : undefined;
  const suggested = proposal ? proposedAccess(proposal.access) : "";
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
  if (isSettled(approval)) {
    const record = approvalRecord(approval, name);
    const Chevron = open ? ChevronUp : ChevronDown;
    return (
      <View>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={record} onPress={() => setOpen(!open)}
          style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text numberOfLines={open ? undefined : 1} style={{ color: tokens.text2, fontSize: 13, lineHeight: 19, fontFamily: fonts.sans, flexShrink: 1 }}>{record}</Text>
          <Chevron size={15} color={tokens.text3} />
        </Pressable>
        {open && <Text style={{ fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, color: tokens.text, backgroundColor: tokens.code, borderRadius: 6, padding: 8 }}>{approvalInput(approval.input)}</Text>}
        {problem ? <Text style={{ color: tokens.warn, fontSize: 14, fontFamily: fonts.sans, lineHeight: 20 }}>{problem}</Text> : null}
      </View>
    );
  }
  return (
    <View style={{ borderColor: pending ? tokens.lineStrong : tokens.line, borderWidth: 1, borderRadius: 12, padding: 14, gap: 8, backgroundColor: tokens.surface }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, flexShrink: 1 }}>{pending ? `${approval.counterpart?.name ?? name} needs your OK` : words(approval.status)}</Text>
        {pending && <Text style={{ color: seconds < 60 ? tokens.warn : tokens.text2, fontSize: 13, fontFamily: fonts.sans }}>{seconds ? `Expires in ${timeLeft(seconds)}` : "Expiring"}</Text>}
      </View>
      <Text style={{ color: tokens.text, fontSize: 17, fontFamily: fonts.bold }}>{pending ? ask : title.replace(" wants to ", " asked to ")}</Text>
      {approval.tool === "write_file" && approval.counterpart?.workspace && <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans }}>In {approval.counterpart.workspace}</Text>}
      {approval.actionClass === "commitment" && <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans }}>The commitment details are written by the assistant. Check that they match what it will do.</Text>}
      {proposal ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: tokens.text, fontSize: 15, fontFamily: fonts.semiBold }}>{approval.choice?.name ?? proposal.name} · {approval.choice?.role ?? proposal.role}</Text>
          <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>Handles: {proposal.responsibilities.join("; ")}</Text>
          {proposalFacts(proposal).map(({ label, text }) => <Text key={label} style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>{label}: {text}</Text>)}
          {suggested ? <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>Suggested access: {suggested}.</Text> : null}
          {pending ? (
            <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>
              Access is granted on the computer. Approving from your phone creates it with no access.
            </Text>
          ) : approval.choice ? (
            <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>
              Created with the access chosen on the computer. Change it in OpenDual there.
            </Text>
          ) : (
            <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>
              Created with no access. Grant access on the computer in OpenDual.
            </Text>
          )}
        </View>
      ) : fields ? (
        <>
          {fields.length > 0 && <View style={{ borderColor: tokens.line, borderTopWidth: 1 }}>
            {fields.map(({ label, text }, index) => (
              <View key={index} style={{ borderColor: tokens.line, borderBottomWidth: 1, paddingVertical: 8, gap: 2 }}>
                <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans }}>{label}</Text>
                <Text selectable style={{ color: tokens.text, fontSize: 15, lineHeight: 22, fontFamily: fonts.sans }}>{text}</Text>
              </View>
            ))}
          </View>}
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: full }} accessibilityLabel="Technical details" onPress={() => setFull(!full)} style={{ minHeight: 48, justifyContent: "center" }}>
            <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans }}>{full ? "Hide technical details" : "Technical details"}</Text>
          </Pressable>
          {full && <Text style={{ fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, color: tokens.text, backgroundColor: tokens.code, borderRadius: 6, padding: 8 }}>{approvalInput(approval.input)}</Text>}
        </>
      ) : (
        <>
          <Text style={{ fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, color: tokens.text, backgroundColor: tokens.code, borderRadius: 6, padding: 8 }}>{full ? approvalInput(approval.input) : preview.lines.join("\n")}</Text>
          {preview.more > 0 && <Pressable accessibilityRole="button" accessibilityLabel={full ? "Show less" : `Show ${preview.more} more lines`} onPress={() => setFull(!full)} style={{ minHeight: 48, justifyContent: "center" }}>
            <Text style={{ color: tokens.accentInk, fontFamily: fonts.bold, textDecorationLine: "underline" }}>{full ? "Show less" : `Show ${preview.more} more lines`}</Text>
          </Pressable>}
        </>
      )}
      {pending && approval.forChat && (
        <View style={{ gap: 6 }}>
          <Button label="Allow all for this session" variant="secondary" disabled={saving || !seconds} onPress={() => void answer("approve_chat")} />
          <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>{ALLOW_ALL_NOTE}</Text>
        </View>
      )}
      {pending && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          <Button label="Don't allow" variant="secondary" disabled={saving || !seconds} onPress={() => void answer("reject")} />
          <Button label={proposal ? "Approve" : approval.tool === "browser_sign_in" ? "Done" : "Allow once"} disabled={saving || !seconds} loading={saving} onPress={() => void answer("approve")} />
        </View>
      )}
      {problem ? <Text style={{ color: tokens.warn, fontSize: 14, fontFamily: fonts.sans, lineHeight: 20 }}>{problem}</Text> : null}
    </View>
  );
}

function Timeline({ run, thread, close }: { run: Run; thread: Thread; close: () => void }) {
  const { tokens } = useTheme();
  const waiting = thread.approvals.some((approval) => approval.runId === run.id && approval.status === "pending");
  const steps = groupSteps(workSteps(thread.events, run.id, waiting));
  const notes = { running: "In progress", done: "", failed: "This step failed", asking: "Waiting for you", declined: "Not done" };
  return (
    <View style={{ flex: 1, backgroundColor: tokens.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 56, paddingHorizontal: 16, backgroundColor: tokens.bgRail, borderBottomColor: tokens.line, borderBottomWidth: 1 }}>
        <Text style={{ color: tokens.text, fontSize: 18, fontFamily: fonts.bold }}>Activity</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Done" onPress={close} style={{ minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: tokens.accentInk, fontSize: 15, fontFamily: fonts.semiBold }}>Done</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        <Text style={{ color: tokens.text, fontSize: 15, fontFamily: fonts.bold }}>Latest request · {run.status === "finished" ? endingText(run.outcome) : waiting ? "Waiting for you" : words(run.status)}</Text>
        {steps.length ? steps.map((step) => (
          <View key={step.id} style={{ flexDirection: "row", gap: 10, alignItems: "flex-start" }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 7, backgroundColor: step.state === "done" ? tokens.live : step.state === "running" ? tokens.lineStrong : tokens.warn }} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: tokens.text, fontSize: 15, fontFamily: fonts.semiBold, lineHeight: 22 }}>{step.label}{step.count > 1 ? `, ${step.count} times` : ""}</Text>
              {notes[step.state] ? <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans, lineHeight: 19 }}>{[notes[step.state], step.detail].filter(Boolean).join(" · ")}</Text> : null}
            </View>
          </View>
        )) : <Text style={{ color: tokens.text2, fontSize: 13, fontFamily: fonts.sans }}>{run.status === "finished" ? "It answered without using any tools." : "Each step shows here as it happens."}</Text>}
      </ScrollView>
    </View>
  );
}
