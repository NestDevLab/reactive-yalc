export const CHAT_GATEWAY_VERSION = 1;

export type ChatActivity = 'connected' | 'working' | 'awaiting-approval' | 'sending' | 'unavailable';
export type ChatMessageState = 'pending' | 'posted' | 'streaming' | 'failed' | 'uncertain';

export interface ChatPermissions {
  read: boolean;
  write: boolean;
  approve: boolean;
}

export interface ChatProviderCapabilities {
  imageMediaTypes: readonly string[];
  acceptsFiles: boolean;
  canInterrupt: boolean;
  canDownloadAttachments: boolean;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  /** Optional adapter metadata. The shared UI downloads through the gateway. */
  downloadUrl?: string;
}

export interface ChatMessage {
  id: string;
  authorId: string;
  role: 'user' | 'assistant' | 'system';
  createdAt: string;
  text: string;
  turnId?: string;
  phase?: string;
  state?: ChatMessageState;
  clientMessageId?: string;
  attachments?: readonly ChatAttachment[];
}

export interface ChatActor {
  id: string;
  label: string;
  secondaryLabel?: string;
}

export interface ChatMessagePage {
  /** Oldest to newest. IDs and client IDs are stable across reads and updates. */
  messages: readonly ChatMessage[];
  /** A null cursor marks the end of history. Any string is opaque. */
  olderCursor: string | null;
}

export interface ChatActivityState {
  activity: ChatActivity;
  connected: boolean;
  activeTurnId?: string;
}

export interface ChatView extends ChatMessagePage, ChatActivityState {
  id: string;
  title: string;
  viewerId: string;
  participants: readonly ChatActor[];
  capabilities: ChatProviderCapabilities;
  permissions?: ChatPermissions;
  /** Stream checkpoint for this snapshot. */
  updatesCursor: string;
}

export type ChatUpdate =
  | { type: 'messages'; messages: readonly ChatMessage[] }
  | { type: 'activity'; state: ChatActivityState }
  | { type: 'permissions'; permissions: ChatPermissions }
  | { type: 'reset' };

export interface ChatDraft {
  readonly text: string;
  readonly attachments: readonly File[];
}

export interface ChatSendRequest<Context = unknown> extends ChatDraft {
  readonly clientMessageId: string;
  readonly context?: Context;
}

export type ChatSendResult =
  | { state: 'pending' }
  | { state: 'posted'; message: ChatMessage };

export type ChatGatewayErrorCode = 'session-expired' | 'forbidden' | 'rejected' | 'uncertain' | 'unavailable';

export class ChatGatewayError extends Error {
  constructor(readonly code: ChatGatewayErrorCode, message: string = code) {
    super(message);
    this.name = 'ChatGatewayError';
  }
}

/**
 * The host adapter owns authentication and maps its errors to ChatGatewayError.
 * The stream starts after the view checkpoint and emits ordered upserts. Adapters
 * must discard superseded snapshots and emit activity for turn transitions.
 * Emit reset when replay from the checkpoint is no longer available.
 */
export interface ChatGateway<Context = unknown> {
  readonly version: typeof CHAT_GATEWAY_VERSION;
  view(conversationId: string, signal: AbortSignal): Promise<ChatView>;
  history(conversationId: string, query: { before: string; limit: number }, signal: AbortSignal): Promise<ChatMessagePage>;
  /** A repeated client ID with the identical request must be idempotent. */
  send(conversationId: string, request: ChatSendRequest<Context>, signal: AbortSignal): Promise<ChatSendResult>;
  stream(conversationId: string, after: string, signal: AbortSignal): AsyncIterable<ChatUpdate>;
  /** Resolve when the specified turn has stopped. */
  interrupt(conversationId: string, turnId: string, signal: AbortSignal): Promise<void>;
  downloadAttachment(conversationId: string, messageId: string, attachmentId: string, signal: AbortSignal): Promise<Blob>;
}
