import type { RecordValue } from "./store.js";
import type { RelayScope } from "./chert/protocol.js";
export interface Binding extends RecordValue {
  id: string;
  projectId: string;
  projectName: string;
  lineId: string;
  /** All credentials, verified owner phone and callable line are sealed with field-specific AAD. */
  grant: string;
  phone: string;
  line: string;
  ownerDigest: string;
  tavusKey?: string;
  palId?: string;
  palName?: string;
  faceId?: string;
  memoryEnabled: boolean;
  scope?: RelayScope;
  connection?: string;
  recovery?: string;
  status: "setup" | "ready" | "disconnecting" | "disconnected" | "paused";
  reason?: string;
  minutesLeft?: number;
  updatedAt: number;
}
export interface Setup extends RecordValue {
  id: string;
  createdAt: number;
  expiresAt: number;
  login?: string;
  loginStartedAt?: number;
  bindingId?: string;
  pendingKey?: string;
  lastPollAt?: number;
}
export interface CallRecord extends RecordValue {
  id: string;
  bindingId: string;
  requestId: string;
  scope: RelayScope;
  createdAt: number;
  expiresAt: number;
  state:
    | "claimed"
    | "creating"
    | "uncertain"
    | "preparing"
    | "accepted"
    | "active"
    | "cleanup"
    | "ended";
  terminal: boolean;
  conversationName: string;
  conversationId?: string;
  conversationEnded?: boolean;
  roomName: string;
  roomDeleted?: boolean;
  decision?: string;
  /** Session-specific cleanup key is encrypted and removed on terminal cleanup. */
  tavusKey?: string;
  callbackSecret?: string;
  reason?: string;
  endedAt?: number;
}
