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

export interface ChatSurfaceState {
  readonly draft?: {
    readonly text: string;
    readonly attachments: readonly ChatPendingAttachment[];
  };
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
  const id = storageKey(key);
  const write = () => {
    try {
      return store.set(key, update);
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
