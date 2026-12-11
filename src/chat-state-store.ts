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

interface StoredChatDraft {
  readonly text: string;
  readonly attachments: readonly ChatPendingAttachment[];
  /** Preserve this opaque revision when saving and restoring a draft. */
  readonly revision?: string;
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

export function matchesChatDraft(a: StoredChatDraft | undefined, b: StoredChatDraft) {
  return a !== undefined && a.revision === b.revision && a.text === b.text
    && a.attachments.length === b.attachments.length
    && a.attachments.every((file, index) => matchesChatAttachment(file, b.attachments[index]));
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
type DraftAcknowledgment = (draft: StoredChatDraft) => void;
const draftListeners = new WeakMap<ChatStateStore, Map<string, Set<DraftAcknowledgment>>>();

export function onChatDraftAcknowledged(store: ChatStateStore, key: ChatStateKey, listener: DraftAcknowledgment) {
  const id = storageKey(key);
  let conversations = draftListeners.get(store);
  if (!conversations) {
    conversations = new Map<string, Set<DraftAcknowledgment>>();
    draftListeners.set(store, conversations);
  }
  let listeners = conversations.get(id);
  if (!listeners) {
    listeners = new Set<DraftAcknowledgment>();
    conversations.set(id, listeners);
  }
  listeners.add(listener);
  return () => {
    if (listeners.delete(listener) && !listeners.size) conversations.delete(id);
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
  queueChatStateWrite(store, key, () => store.set(key, update));
}

export function acknowledgeChatDraft(store: ChatStateStore, key: ChatStateKey, draft: StoredChatDraft) {
  queueChatStateWrite(store, key, () => {
    const clearIfMatching = (saved: ChatSurfaceState | undefined) => {
      if (matchesChatDraft(saved?.draft, draft)) return store.set(key, { draft: emptyStoredDraft });
    };
    const saved = store.get(key);
    return saved && 'then' in saved ? saved.then(clearIfMatching) : clearIfMatching(saved);
  });
  draftListeners.get(store)?.get(storageKey(key))?.forEach((listener) => listener(draft));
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
