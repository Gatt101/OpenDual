import type { Approval, ApprovalDecision, Conversation, ProviderKind, Run, Settings, StreamEvent } from "@opendual/protocol";
import type { ConversationState } from "@opendual/protocol/companion";

export type { ConversationState } from "@opendual/protocol/companion";

export interface CredentialState {
  source: "stored" | "environment" | "missing";
  available: boolean;
  /** For a stored OpenAI-compatible key: the only server origin it is sent to. */
  origin?: string;
}

export interface PhoneDevice {
  id: string;
  name: string | null;
  status: "pending" | "paired";
  pairedAt: number | null;
  expiresAt: number | null;
  lastSeenAt: number | null;
}

export interface PhoneState {
  enabled: boolean;
  running: boolean;
  urls: string[];
  devices: PhoneDevice[];
  error: string | null;
}

/** A pairing code to show. The QR modules carry the device key, so this never leaves the desktop. */
export interface PairingView {
  deviceId: string;
  urls: string[];
  expiresAt: number;
  qr: { size: number; dark: boolean[] };
}

export type FeedState = "connecting" | "live" | "reconnecting";
export interface FeedStatus { conversationId: string; state: FeedState }

export interface DesktopApi {
  list(): Promise<Conversation[]>;
  create(title: string): Promise<Conversation>;
  conversation(id: string): Promise<ConversationState>;
  send(id: string, text: string): Promise<Run>;
  stop(id: string): Promise<Run>;
  decide(id: string, decision: ApprovalDecision): Promise<Approval>;
  settings(): Promise<Settings>;
  credential(provider: ProviderKind): Promise<CredentialState>;
  saveSettings(value: Settings): Promise<Settings>;
  saveKey(provider: ProviderKind, value: string | null, baseUrl?: string): Promise<CredentialState>;
  watch(conversationId: string | null): Promise<void>;
  phone(): Promise<PhoneState>;
  setPhone(enabled: boolean): Promise<PhoneState>;
  pairPhone(): Promise<PairingView>;
  revokePhone(deviceId: string): Promise<PhoneState>;
  cancelPairing(deviceId: string): Promise<void>;
  onEvent(listener: (event: StreamEvent) => void): () => void;
  onStatus(listener: (status: FeedStatus) => void): () => void;
  ready(): void;
}

export const channels = {
  list: "opendual:list",
  create: "opendual:create",
  conversation: "opendual:conversation",
  send: "opendual:send",
  stop: "opendual:stop",
  decide: "opendual:decide",
  settings: "opendual:settings",
  credential: "opendual:credential",
  saveSettings: "opendual:save-settings",
  saveKey: "opendual:save-key",
  watch: "opendual:watch",
  phone: "opendual:phone",
  setPhone: "opendual:set-phone",
  pairPhone: "opendual:pair-phone",
  revokePhone: "opendual:revoke-phone",
  cancelPairing: "opendual:cancel-pairing",
  event: "opendual:event",
  status: "opendual:feed-status",
  ready: "opendual:ready",
} as const;
