import type { ChatSendRequest } from './chat-gateway.js';

export interface ChatStateKey {
  readonly conversationId: string;
  /** Use the same key across surfaces within one authenticated grant. */
  readonly sessionKey: string;
}

export interface ChatPendingAttachment {
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly lastModified: number;
}

export interface ChatReadingPosition {
  readonly messageId: string;
  /** The message's top relative to the transcript viewport, in pixels. */
  readonly offset: number;
}

interface StoredChatPayload {
  readonly text: string;
  readonly attachments: readonly ChatPendingAttachment[];
}

interface StoredChatDraft extends StoredChatPayload {
  /** Preserve this opaque revision when saving and restoring a draft. */
  readonly revision?: string;
  /** Preserve the gateway identity when saving and restoring a submitted draft. */
  readonly clientMessageId?: string;
  /** Preserve the submitted payload while edits to an unconfirmed draft are stored. */
  readonly submittedPayload?: StoredChatPayload;
}

export interface ChatSurfaceState {
  readonly draft?: StoredChatDraft;
  /** Null follows the latest message. */
  readonly readingPosition?: ChatReadingPosition | null;
}

export interface ChatStateStore {
  get(key: ChatStateKey): ChatSurfaceState | undefined | Promise<ChatSurfaceState | undefined>;
  /** Merge supplied fields into the stored state, leaving omitted fields in place. */
  set(key: ChatStateKey, update: ChatSurfaceState): void | Promise<void>;
}

function storageKey({ conversationId, sessionKey }: ChatStateKey) {
  return JSON.stringify([sessionKey, conversationId]);
}

const emptyStoredDraft: StoredChatDraft = { text: '', attachments: [] };

export function matchesChatAttachment(a: ChatPendingAttachment, b: ChatPendingAttachment) {
  return a.name === b.name && a.mediaType === b.mediaType && a.size === b.size && a.lastModified === b.lastModified;
}

function matchesChatPayload(a: StoredChatPayload, b: StoredChatPayload) {
  return a.text === b.text
    && a.attachments.length === b.attachments.length
    && a.attachments.every((file, index) => matchesChatAttachment(file, b.attachments[index]));
}

export function matchesChatDraft(a: StoredChatDraft | undefined, b: StoredChatDraft) {
  return a !== undefined && a.revision === b.revision && matchesChatPayload(a, b);
}

export function matchesAcknowledgedChatDraft(current: StoredChatDraft | undefined, submitted: StoredChatDraft) {
  if (current?.clientMessageId && current.clientMessageId === submitted.clientMessageId
    && (current.submittedPayload || submitted.submittedPayload)) return true;
  return !submitted.submittedPayload && matchesChatDraft(current, submitted);
}

export function draftAfterChatAcknowledgment(draft: StoredChatDraft): StoredChatDraft | undefined {
  const { clientMessageId, submittedPayload, ...current } = draft;
  if (submittedPayload && !matchesChatPayload(current, submittedPayload)) return current;
}

export function createMemoryChatStateStore(): ChatStateStore {
  const values = new Map<string, ChatSurfaceState>();
  return {
    get: (key) => values.get(storageKey(key)),
    set(key, update) {
      const id = storageKey(key);
      values.set(id, { ...values.get(id), ...update });
    },
  };
}

// A new surface must observe pending writes from the previous surface. Keep
// synchronous stores synchronous and order asynchronous writes per conversation.
const pendingWrites = new WeakMap<ChatStateStore, Map<string, Promise<void>>>();
type DraftStatus = 'pending' | 'settled' | 'acknowledged';
type DraftListener = (draft: StoredChatDraft, status: DraftStatus) => void;
const draftListeners = new WeakMap<ChatStateStore, Map<string, Set<DraftListener>>>();
const pendingDrafts = new WeakMap<ChatStateStore, Map<string, Set<StoredChatDraft>>>();
// Share the exact request with other surfaces without writing files or context
// to the host's storage adapter.
type PreparedDraft = { draft: StoredChatDraft; request: ChatSendRequest };
const preparedDrafts = new WeakMap<ChatStateStore, Map<string, Map<string, PreparedDraft>>>();

export function preparedChatDraft(store: ChatStateStore, key: ChatStateKey, draft: StoredChatDraft) {
  if (!draft.clientMessageId) return;
  const prepared = preparedDrafts.get(store)?.get(storageKey(key))?.get(draft.clientMessageId);
  if (prepared && matchesChatDraft(prepared.draft, draft)) return prepared.request;
}

export function onChatDraftChange(store: ChatStateStore, key: ChatStateKey, listener: DraftListener) {
  const id = storageKey(key);
  let conversations = draftListeners.get(store);
  if (!conversations) {
    conversations = new Map();
    draftListeners.set(store, conversations);
  }
  let listeners = conversations.get(id);
  if (!listeners) {
    listeners = new Set();
    conversations.set(id, listeners);
  }
  listeners.add(listener);
  return () => {
    if (listeners.delete(listener) && !listeners.size) conversations.delete(id);
  };
}

function notifyDraft(store: ChatStateStore, key: ChatStateKey, draft: StoredChatDraft, status: DraftStatus) {
  draftListeners.get(store)?.get(storageKey(key))?.forEach((listener) => listener(draft, status));
}

export function pendingChatDraft(store: ChatStateStore, key: ChatStateKey, draft: StoredChatDraft) {
  const pending = pendingDrafts.get(store)?.get(storageKey(key));
  return pending && [...pending].find((submission) => matchesChatDraft(submission, draft));
}

export function beginChatDraftSubmission(store: ChatStateStore, key: ChatStateKey, draft: StoredChatDraft, clientMessageId: string) {
  const id = storageKey(key);
  let conversations = pendingDrafts.get(store);
  if (!conversations) {
    conversations = new Map();
    pendingDrafts.set(store, conversations);
  }
  let submissions = conversations.get(id);
  if (!submissions) {
    submissions = new Set();
    conversations.set(id, submissions);
  }
  const submitted = { ...draft, clientMessageId };
  let saved = draft;
  submissions.add(submitted);
  notifyDraft(store, key, submitted, 'pending');
  return {
    recordRequest(request: ChatSendRequest) {
      let requestsByChat = preparedDrafts.get(store);
      if (!requestsByChat) {
        requestsByChat = new Map();
        preparedDrafts.set(store, requestsByChat);
      }
      let requests = requestsByChat.get(id);
      if (!requests) {
        requests = new Map();
        requestsByChat.set(id, requests);
      }
      const prepared = { draft: submitted, request };
      requests.set(clientMessageId, prepared);
      saved = submitted;
      updateStoredDraft(store, key, (current) => {
        if (matchesChatDraft(current, draft)) return submitted;
        if (requests.get(clientMessageId) === prepared) requests.delete(clientMessageId);
      });
    },
    settle() {
      submissions.delete(submitted);
      if (!submissions.size) conversations.delete(id);
      notifyDraft(store, key, saved, 'settled');
    },
  };
}

export async function readChatState(store: ChatStateStore, key: ChatStateKey) {
  try {
    const pending = pendingWrites.get(store)?.get(storageKey(key));
    if (pending) await pending;
    return await store.get(key);
  } catch {
    return undefined;
  }
}

export function writeChatState(store: ChatStateStore, key: ChatStateKey, update: ChatSurfaceState) {
  if (update.draft) preparedDrafts.get(store)?.delete(storageKey(key));
  queueChatStateWrite(store, key, () => store.set(key, update));
}

export function acknowledgeChatDraft(store: ChatStateStore, key: ChatStateKey, draft: StoredChatDraft) {
  const requests = preparedDrafts.get(store)?.get(storageKey(key));
  if (requests) {
    for (const [id, prepared] of requests) {
      if (matchesChatDraft(prepared.draft, draft)) requests.delete(id);
    }
  }
  updateStoredDraft(store, key, (current) => {
    if (current && matchesAcknowledgedChatDraft(current, draft)) {
      return draftAfterChatAcknowledgment(current) ?? emptyStoredDraft;
    }
  });
  notifyDraft(store, key, draft, 'acknowledged');
}

function updateStoredDraft(
  store: ChatStateStore, key: ChatStateKey, update: (current?: StoredChatDraft) => StoredChatDraft | undefined,
) {
  queueChatStateWrite(store, key, () => {
    const updateDraft = (saved: ChatSurfaceState | undefined) => {
      const next = update(saved?.draft);
      if (next) return store.set(key, { draft: next });
    };
    const saved = store.get(key);
    return saved && 'then' in saved ? saved.then(updateDraft) : updateDraft(saved);
  });
}

function queueChatStateWrite(store: ChatStateStore, key: ChatStateKey, operation: () => void | Promise<void>) {
  const id = storageKey(key);
  const write = () => {
    try {
      return operation();
    } catch {
      return undefined;
    }
  };
  let writes = pendingWrites.get(store);
  const previous = writes?.get(id);
  const result = previous ? previous.then(write) : write();
  if (!result) return;

  if (!writes) {
    writes = new Map();
    pendingWrites.set(store, writes);
  }
  const queue = writes;
  const settled = Promise.resolve(result).catch(() => undefined);
  queue.set(id, settled);
  void settled.then(() => {
    if (queue.get(id) === settled) queue.delete(id);
  });
}
