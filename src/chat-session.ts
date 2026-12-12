import {
  acknowledgeChatDraft, beginChatDraftSubmission, draftAfterChatAcknowledgment, matchesAcknowledgedChatDraft,
  matchesChatAttachment, matchesChatDraft, onChatDraftChange, pendingChatDraft, preparedChatDraft, readChatState, writeChatState,
} from './chat-state-store.js';
import type {
  ChatPendingAttachment, ChatReadingPosition, ChatStateKey, ChatStateStore, ChatSurfaceState,
} from './chat-state-store.js';
import { ChatGatewayError } from './chat-gateway.js';
import type {
  ChatActivityState, ChatAttachment, ChatDraft, ChatGateway, ChatMessage, ChatMessagePage,
  ChatProviderCapabilities, ChatSendRequest, ChatView,
} from './chat-gateway.js';

export interface AttachmentLimits {
  maxCount: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

export type AttachmentIssue = 'count' | 'file-size' | 'total-size' | 'media-type';

function validateAttachments(files: readonly ChatPendingAttachment[], limits: AttachmentLimits, capabilities: ChatProviderCapabilities): AttachmentIssue | undefined {
  if (files.length > limits.maxCount) return 'count';
  if (files.some((file) => file.size > limits.maxFileBytes)) return 'file-size';
  if (files.reduce((total, file) => total + file.size, 0) > limits.maxTotalBytes) return 'total-size';
  if (files.some((file) => file.mediaType.startsWith('image/')
    ? !capabilities.imageMediaTypes.includes(file.mediaType)
    : !capabilities.acceptsFiles)) return 'media-type';
}

export type ChatOperation = 'view' | 'history' | 'send' | 'stream' | 'interrupt' | 'download';

export type ChatAccessHandler = (operation: ChatOperation, conversationId: string) => void;

interface SessionOptions<Context> {
  attachmentLimits?: AttachmentLimits;
  pageSize?: number;
  createClientMessageId?: () => string;
  prepareDraft?: (draft: ChatDraft, signal: AbortSignal) => Promise<Context | undefined>;
  onSessionExpired?: ChatAccessHandler;
  onForbidden?: ChatAccessHandler;
}

type SessionMessage = ChatMessage & { local?: true };
type PendingAttachment = { id: number; metadata: ChatPendingAttachment; file?: File };
type DraftState = {
  text: string;
  attachments: readonly PendingAttachment[];
  saved?: ChatSurfaceState['draft'];
  submissionPending?: boolean;
  retryUnavailable?: boolean;
};

function attachmentMetadata({ name, type, size, lastModified }: File): ChatPendingAttachment {
  return { name, mediaType: type, size, lastModified };
}

type SessionState = {
  view: ChatView | null;
  messages: readonly SessionMessage[];
  olderCursor: string | null;
  loadingOlder: boolean;
  canReconnect: boolean;
  sending: boolean;
  interrupting: boolean;
  downloading: { messageId: string; attachmentId: string } | null;
  draft: DraftState;
  restorePosition?: ChatReadingPosition | null;
  attachmentIssue?: AttachmentIssue;
  error?: ChatOperation | 'session-expired' | 'forbidden';
};

const emptyDraft: DraftState = { text: '', attachments: [] };

function acknowledgedDraft(draft: DraftState): DraftState {
  const saved = draft.saved && draftAfterChatAcknowledgment(draft.saved);
  return saved ? { text: draft.text, attachments: draft.attachments, saved } : emptyDraft;
}

export const initialChatState: SessionState = {
  view: null,
  messages: [],
  olderCursor: null,
  loadingOlder: false,
  canReconnect: false,
  sending: false,
  interrupting: false,
  downloading: null,
  draft: emptyDraft,
};

function mergeMessages(...batches: (readonly SessionMessage[])[]) {
  const ids = new Map<string, number>();
  const clients = new Map<string, number>();
  const messages: (SessionMessage | undefined)[] = [];
  for (const batch of batches) {
    for (const message of batch) {
      const id = message.local ? `local:${message.id}` : `remote:${message.id}`;
      const byId = ids.get(id);
      const byClient = message.clientMessageId ? clients.get(message.clientMessageId) : undefined;
      const index = byId ?? byClient ?? messages.length;
      if (byClient != null && byClient !== index) messages[byClient] = undefined;
      const clientMessageId = message.clientMessageId ?? messages[index]?.clientMessageId;
      messages[index] = clientMessageId ? { ...message, clientMessageId } : message;
      ids.set(id, index);
      if (clientMessageId) clients.set(clientMessageId, index);
    }
  }
  return messages.filter((message): message is SessionMessage => message != null);
}

function clientId() {
  return globalThis.crypto.randomUUID?.()
    ?? Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isLocal(message: SessionMessage) {
  return message.local === true;
}

export class ChatSession<Context> {
  private scope = new AbortController();
  private state = initialChatState;
  private connecting = false;
  private historyGeneration = 0;
  private stoppedTurnId?: string;
  private nextAttachmentId = 0;
  private persistenceActive = true;
  private persistenceGeneration = 0;
  private restoreStarted = false;
  private draftRevision = 0;
  private readingRevision = 0;
  private restoreCursors = new Set<string>();
  private retry?: { draft: DraftState; request: ChatSendRequest<Context> };
  private unsubscribeDraftChanges?: () => void;
  private urls = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private gateway: ChatGateway<Context>,
    private id: string,
    private options: () => SessionOptions<Context>,
    private update: (state: SessionState) => void,
    private persistence?: { store: ChatStateStore; key: ChatStateKey },
  ) {
    if (persistence) {
      this.unsubscribeDraftChanges = onChatDraftChange(persistence.store, persistence.key, (saved, status) => {
        const { draft } = this.state;
        if (status === 'acknowledged') {
          if (matchesAcknowledgedChatDraft(draft.saved, saved)) this.edit(acknowledgedDraft(draft), false);
        } else if (matchesChatDraft(draft.saved, saved)) {
          if (saved.clientMessageId && this.canonicalFor(saved.clientMessageId)) {
            this.clearSentDraft(draft);
          } else {
            this.patch({ draft: this.withSubmission(draft, saved, status === 'pending') });
          }
        }
      });
    }
  }

  dispose() {
    this.scope.abort();
    this.unsubscribeDraftChanges?.();
    for (const [url, timer] of this.urls) {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
    }
    this.urls.clear();
  }

  private patch(patch: Partial<SessionState>) {
    if (this.scope.signal.aborted) return;
    this.state = { ...this.state, ...patch };
    this.update(this.state);
  }

  setPersistenceActive(active: boolean) {
    if (!this.persistence || active === this.persistenceActive) return;
    this.persistenceActive = active;
    this.persistenceGeneration++;
    this.restoreStarted = false;
    this.restoreCursors.clear();
    this.patch({ restorePosition: undefined });
    if (active && this.state.view) void this.restoreSurfaceState();
  }

  private async restoreSurfaceState() {
    if (!this.persistence || !this.persistenceActive || this.restoreStarted) return;
    this.restoreStarted = true;
    const { store, key } = this.persistence;
    const { draftRevision, readingRevision, persistenceGeneration } = this;
    const changes: { draft: NonNullable<ChatSurfaceState['draft']>; acknowledged: boolean }[] = [];
    const unsubscribe = onChatDraftChange(store, key, (draft, status) => {
      changes.push({ draft, acknowledged: status === 'acknowledged' });
    });
    this.scope.signal.addEventListener('abort', unsubscribe, { once: true });
    const saved = await readChatState(store, key);
    unsubscribe();
    this.scope.signal.removeEventListener('abort', unsubscribe);
    if (!saved || this.scope.signal.aborted || persistenceGeneration !== this.persistenceGeneration) return;
    // An async read can overlap submission or acknowledgment in another surface.
    const lastMatchingChange = changes.filter(({ draft }) => matchesChatDraft(saved.draft, draft)).at(-1);
    const restoredDraft = saved.draft && changes.some(({ draft, acknowledged }) =>
      acknowledged && matchesAcknowledgedChatDraft(saved.draft, draft))
      ? draftAfterChatAcknowledgment(saved.draft)
      : lastMatchingChange?.draft ?? saved.draft;
    if (restoredDraft && this.draftRevision === draftRevision && !this.state.sending
      && (persistenceGeneration > 0 || draftRevision === 0)) {
      const pending = pendingChatDraft(store, key, restoredDraft);
      const draft = pending ?? restoredDraft;
      this.restoreDraft(draft, Boolean(pending));
      if (draft.clientMessageId && this.canonicalFor(draft.clientMessageId)) {
        this.clearSentDraft(this.state.draft);
      }
    }
    if (this.readingRevision === readingRevision) this.patch({ restorePosition: saved.readingPosition });
  }

  private restoreDraft(saved: NonNullable<ChatSurfaceState['draft']>, submissionPending: boolean) {
    const { draft } = this.state;
    const current = [...draft.attachments];
    const attachments = saved.attachments.map((metadata) => {
      const index = current.findIndex((item) => matchesChatAttachment(item.metadata, metadata));
      if (index >= 0) return current.splice(index, 1)[0];
      return { id: ++this.nextAttachmentId, metadata };
    });
    const restored = this.withSubmission({ text: saved.text, attachments }, saved, submissionPending);
    if (matchesChatDraft(draft.saved, saved) && draft.saved?.clientMessageId === saved.clientMessageId
      && draft.submissionPending === submissionPending && draft.retryUnavailable === restored.retryUnavailable) return;
    this.edit(restored, false);
  }

  private sharedRequest(saved: DraftState['saved']) {
    if (!this.persistence || !saved?.clientMessageId) return;
    const { store, key } = this.persistence;
    return preparedChatDraft(store, key, saved) as ChatSendRequest<Context> | undefined;
  }

  private withSubmission(draft: DraftState, saved: NonNullable<DraftState['saved']>, submissionPending: boolean): DraftState {
    const localRequest = this.retry?.request;
    const request = (localRequest && localRequest.clientMessageId === saved.clientMessageId ? localRequest : undefined)
      ?? this.sharedRequest(saved);
    const attachments = request ? draft.attachments.map((item, index) => ({ ...item, file: request.attachments[index] }))
      : draft.attachments;
    return {
      ...draft, attachments, saved, submissionPending,
      retryUnavailable: Boolean(saved.clientMessageId && !submissionPending && !request),
    };
  }

  recordReadingPosition(position: ChatReadingPosition | null) {
    if (!this.persistence || !this.persistenceActive || !this.state.view || this.scope.signal.aborted) return;
    this.readingRevision++;
    if (this.state.restorePosition !== undefined) this.patch({ restorePosition: undefined });
    const { store, key } = this.persistence;
    writeChatState(store, key, { readingPosition: position });
  }

  restoreOlderPosition() {
    const { restorePosition, olderCursor, messages, loadingOlder, error } = this.state;
    if (!restorePosition || olderCursor === null || loadingOlder || error === 'history'
      || messages.some((message) => !isLocal(message) && message.id === restorePosition.messageId)) return;
    if (this.restoreCursors.has(olderCursor)) {
      this.patch({ restorePosition: undefined });
      return;
    }
    this.restoreCursors.add(olderCursor);
    void this.loadOlder();
  }

  private isCurrentDraft(draft: DraftState) {
    return this.state.draft === draft || (draft.saved && matchesChatDraft(this.state.draft.saved, draft.saved));
  }

  private clearSentDraft(draft: DraftState, patch: Partial<SessionState> = {}) {
    this.patch(this.isCurrentDraft(draft) ? { ...patch, draft: acknowledgedDraft(this.state.draft) } : patch);
    if (this.persistence && draft.saved) {
      const { store, key } = this.persistence;
      acknowledgeChatDraft(store, key, draft.saved);
    }
  }

  private deny(code: 'session-expired' | 'forbidden', operation: ChatOperation) {
    this.patch({ ...initialChatState, attachmentIssue: undefined, restorePosition: undefined, error: code });
    if (this.persistence) {
      const { store, key } = this.persistence;
      writeChatState(store, key, { draft: { text: '', attachments: [] }, readingPosition: null });
    }
    this.retry = undefined;
    this.dispose();
    const options = this.options();
    (code === 'forbidden' ? options.onForbidden : options.onSessionExpired)?.(operation, this.id);
  }

  private report(error: unknown, operation: ChatOperation) {
    if (this.scope.signal.aborted) return;
    const code = error instanceof ChatGatewayError ? error.code : undefined;
    if (code === 'session-expired' || code === 'forbidden') {
      this.deny(code, operation);
      return;
    }
    this.patch({ error: operation });
  }

  private page(before: string) {
    return this.gateway.history(this.id, { before, limit: this.options().pageSize ?? 50 }, this.scope.signal);
  }

  private async catchUp(view: ChatView): Promise<ChatMessagePage> {
    const previous = this.state.messages.filter((message) => !isLocal(message));
    if (!previous.length) return view;
    const known = new Set(previous.map((message) => message.id));
    const pages = [view.messages];
    const seenCursors = new Set<string>();
    let cursor = view.olderCursor;
    let page = view.messages;
    while (!page.some((message) => known.has(message.id)) && cursor !== null && !this.scope.signal.aborted) {
      if (seenCursors.has(cursor)) throw new ChatGatewayError('unavailable');
      seenCursors.add(cursor);
      const older = await this.page(cursor);
      page = older.messages;
      pages.push(page);
      cursor = older.olderCursor;
    }
    if (!page.some((message) => known.has(message.id))) {
      return { messages: mergeMessages(...pages.reverse()), olderCursor: cursor };
    }
    return {
      messages: mergeMessages(previous, ...pages.reverse()),
      olderCursor: this.state.olderCursor,
    };
  }

  async connect() {
    if (this.connecting || this.scope.signal.aborted) return;
    this.connecting = true;
    this.patch({ canReconnect: false, error: undefined });
    const signal = this.scope.signal;
    let operation: ChatOperation = 'view';
    try {
      while (!signal.aborted) {
        this.historyGeneration++;
        this.patch({ loadingOlder: false });
        operation = 'view';
        const view = await this.gateway.view(this.id, signal);
        if (signal.aborted) return;
        if (view.permissions?.read === false) {
          this.deny('forbidden', operation);
          return;
        }
        operation = 'history';
        const page = await this.catchUp(view);
        if (signal.aborted) return;
        this.historyGeneration++;
        this.patch({ view: { ...view, ...this.afterStop(view) }, olderCursor: page.olderCursor, loadingOlder: false });
        this.acceptMessages(this.withLocalMessages(page.messages));
        void this.restoreSurfaceState();
        operation = 'stream';
        if (!await this.listen(view.updatesCursor)) break;
      }
    } catch (error) {
      this.report(error, operation);
    } finally {
      this.connecting = false;
      const view = this.state.view;
      this.patch({
        canReconnect: true,
        view: view ? { ...view, connected: false, activity: 'unavailable' } : view,
      });
    }
  }

  private async listen(checkpoint: string) {
    const signal = this.scope.signal;
    for await (const event of this.gateway.stream(this.id, checkpoint, signal)) {
      const view = this.state.view;
      if (signal.aborted || !view) break;
      switch (event.type) {
        case 'messages':
          this.acceptMessages(mergeMessages(this.state.messages, event.messages));
          break;
        case 'activity':
          this.patch({ view: { ...view, ...this.afterStop(event.state) } });
          break;
        case 'permissions':
          if (!event.permissions.read) {
            this.deny('forbidden', 'stream');
            return false;
          }
          this.patch({ view: { ...view, permissions: event.permissions } });
          break;
        case 'reset':
          this.patch({ view: { ...view, connected: false, activity: 'unavailable' } });
          return true;
      }
    }
    return false;
  }

  private withLocalMessages(messages: readonly ChatMessage[]) {
    const confirmed = new Set(messages.map((message) => message.clientMessageId));
    const own = this.state.messages.filter((message) => isLocal(message) && !confirmed.has(message.clientMessageId));
    return [...messages, ...own];
  }

  private acceptMessages(messages: readonly SessionMessage[]) {
    const draft = this.retry?.draft ?? this.state.draft;
    const clientMessageId = this.retry?.request.clientMessageId ?? draft.saved?.clientMessageId;
    if (clientMessageId && messages.some((message) => !isLocal(message) && message.clientMessageId === clientMessageId)) {
      this.retry = undefined;
      this.clearSentDraft(draft, {
        messages,
        error: this.state.error === 'send' ? undefined : this.state.error,
      });
    } else {
      this.patch({ messages });
    }
  }

  async loadOlder() {
    const { olderCursor, loadingOlder } = this.state;
    if (olderCursor === null || loadingOlder || this.scope.signal.aborted) return;
    const generation = this.historyGeneration;
    this.patch({ loadingOlder: true, error: undefined });
    try {
      const { messages, olderCursor: next } = await this.page(olderCursor);
      if (generation !== this.historyGeneration) return;
      const canonical = this.state.messages.filter((message) => !isLocal(message));
      this.acceptMessages(this.withLocalMessages(mergeMessages(messages, canonical)));
      this.patch({ olderCursor: next === olderCursor ? null : next });
    } catch (error) {
      if (generation === this.historyGeneration) this.report(error, 'history');
    } finally {
      if (generation === this.historyGeneration) this.patch({ loadingOlder: false });
    }
  }

  edit(draft: DraftState, persist = true) {
    if (this.scope.signal.aborted) return;
    const persistence = persist && this.persistenceActive ? this.persistence : undefined;
    if (persist) {
      this.draftRevision++;
      const { text, attachments, saved } = draft;
      const unresolved = draft.retryUnavailable ? saved : undefined;
      draft = { text, attachments, ...(unresolved && { retryUnavailable: true }) };
      if (persistence || unresolved) {
        draft.saved = {
          text, attachments: attachments.map(({ metadata }) => metadata), revision: clientId(),
          ...(unresolved && {
            clientMessageId: unresolved.clientMessageId,
            submittedPayload: unresolved.submittedPayload ?? { text: unresolved.text, attachments: unresolved.attachments },
          }),
        };
      }
    }
    const retryId = this.retry?.request.clientMessageId;
    this.retry = undefined;
    this.patch({
      draft,
      messages: retryId ? this.state.messages.filter((message) => !isLocal(message) || message.clientMessageId !== retryId)
        : this.state.messages,
      attachmentIssue: undefined,
      error: this.state.error === 'send' ? undefined : this.state.error,
    });
    if (persistence) writeChatState(persistence.store, persistence.key, { draft: draft.saved });
  }

  addFiles(files: readonly File[]) {
    const { draft, view } = this.state;
    const limits = this.options().attachmentLimits;
    if (!files.length || !view || view.permissions?.write === false || !limits) return;
    const attachments = [...draft.attachments];
    for (const file of files) {
      const metadata = attachmentMetadata(file);
      const index = attachments.findIndex((item) => !item.file && matchesChatAttachment(item.metadata, metadata));
      if (index >= 0) attachments[index] = { ...attachments[index], file };
      else attachments.push({ id: ++this.nextAttachmentId, metadata, file });
    }
    const attachmentIssue = validateAttachments(attachments.map(({ metadata }) => metadata), limits, view.capabilities);
    if (attachmentIssue) this.patch({ attachmentIssue });
    // Selecting the same files again restores the payload of the existing draft.
    else this.edit({ ...draft, attachments }, attachments.length !== draft.attachments.length);
  }

  async send(asNewMessage = false) {
    const { view, sending } = this.state;
    let { draft } = this.state;
    if (!view?.connected || view.permissions?.write === false || sending || draft.submissionPending
      || this.scope.signal.aborted) return;
    const submittedId = draft.saved?.clientMessageId;
    if (submittedId && this.canonicalFor(submittedId)) {
      this.clearSentDraft(draft);
      return;
    }
    let request = asNewMessage ? undefined : this.retry?.request ?? this.sharedRequest(draft.saved);
    if (submittedId && !request && !asNewMessage) {
      this.patch({ draft: { ...draft, retryUnavailable: true } });
      return;
    }
    const { text } = draft;
    const attachments = request?.attachments ?? draft.attachments.flatMap(({ file }) => file ? [file] : []);
    if (attachments.length !== draft.attachments.length) return;
    if (!text.trim() && !attachments.length) return;
    const limits = this.options().attachmentLimits;
    if (attachments.length) {
      const issue = limits ? validateAttachments(draft.attachments.map(({ metadata }) => metadata), limits, view.capabilities) : 'media-type';
      if (issue) {
        this.patch({ attachmentIssue: issue });
        return;
      }
    }
    const options = this.options();
    this.patch({ sending: true, error: undefined, attachmentIssue: undefined });
    const signal = this.scope.signal;
    let optimistic: SessionMessage | undefined;
    let submission: ReturnType<typeof beginChatDraftSubmission> | undefined;
    try {
      let clientMessageId = request?.clientMessageId ?? options.createClientMessageId?.() ?? clientId();
      if (submittedId && asNewMessage) {
        if (clientMessageId === submittedId) clientMessageId = clientId();
        this.edit({ text, attachments: draft.attachments });
        draft = this.state.draft;
      }
      if (this.persistence && draft.saved) {
        const { store, key } = this.persistence;
        submission = beginChatDraftSubmission(store, key, draft.saved, clientMessageId);
      }
      if (!request) {
        const payload = { text, attachments };
        // Context is best effort. The adapter can bound capture time independently.
        const context = options.prepareDraft
          ? await Promise.resolve().then(() => options.prepareDraft!(payload, signal)).catch(() => undefined)
          : undefined;
        request = { ...payload, clientMessageId, ...(context !== undefined && { context }) };
      }
      if (signal.aborted || this.state.view?.permissions?.write === false || !this.state.view?.connected) return;
      if (this.canonicalFor(clientMessageId)) {
        this.retry = undefined;
        this.clearSentDraft(draft);
        return;
      }
      submission?.recordRequest(request);
      optimistic = {
        id: request.clientMessageId,
        local: true,
        clientMessageId: request.clientMessageId,
        authorId: view.viewerId,
        role: 'user',
        text,
        createdAt: new Date().toISOString(),
        state: 'pending',
        attachments: attachments.map((file, index) => ({
          id: String(index), name: file.name, size: file.size, mediaType: file.type,
        })),
      };
      this.patch({ messages: mergeMessages(this.state.messages, [optimistic]) });
      const result = await this.gateway.send(this.id, request, signal);
      // The gateway may accept the send after this surface was disposed.
      this.retry = undefined;
      // A stream upsert may already have supplied a fresher canonical message.
      const canonical = this.canonicalFor(request.clientMessageId);
      this.clearSentDraft(draft, {
        messages: !canonical && result.state === 'posted'
          ? mergeMessages(this.state.messages, [{ ...result.message, clientMessageId: request.clientMessageId }])
          : this.state.messages,
      });
    } catch (error) {
      if (signal.aborted) return;
      const code = error instanceof ChatGatewayError ? error.code : undefined;
      if (code === 'forbidden' || code === 'session-expired') {
        this.report(error, 'send');
        return;
      }
      if (request && this.canonicalFor(request.clientMessageId)) {
        this.retry = undefined;
        this.clearSentDraft(draft);
        return;
      }
      if (request && this.isCurrentDraft(draft)) this.retry = { draft, request };
      if (optimistic) {
        const failed: SessionMessage = { ...optimistic, state: code === 'rejected' ? 'failed' : 'uncertain' };
        this.patch({ messages: mergeMessages(this.state.messages, [failed]) });
      }
      this.report(error, 'send');
    } finally {
      submission?.settle();
      this.patch({ sending: false });
    }
  }

  private canonicalFor(clientMessageId: string) {
    return this.state.messages.find((message) => !isLocal(message) && message.clientMessageId === clientMessageId);
  }

  private afterStop(state: ChatActivityState): ChatActivityState {
    const { activity, connected, activeTurnId } = state;
    if (activeTurnId && activeTurnId === this.stoppedTurnId) {
      return { connected, activity: connected ? 'connected' : 'unavailable', activeTurnId: undefined };
    }
    return { connected, activity, activeTurnId };
  }

  async stop() {
    const { view, interrupting } = this.state;
    const turnId = view?.activeTurnId;
    if (!turnId || !view?.connected || !view.capabilities.canInterrupt
      || view.permissions?.write === false || interrupting || this.scope.signal.aborted) return;
    this.patch({ interrupting: true, error: undefined });
    try {
      await this.gateway.interrupt(this.id, turnId, this.scope.signal);
      this.stoppedTurnId = turnId;
      const current = this.state.view;
      if (current) this.patch({ view: { ...current, ...this.afterStop(current) } });
    } catch (error) {
      this.report(error, 'interrupt');
    } finally {
      this.patch({ interrupting: false });
    }
  }

  async download(message: ChatMessage, attachment: ChatAttachment) {
    const { downloading, view } = this.state;
    const signal = this.scope.signal;
    if (downloading || !view?.capabilities.canDownloadAttachments || isLocal(message) || signal.aborted) return;
    this.patch({ downloading: { messageId: message.id, attachmentId: attachment.id }, error: undefined });
    try {
      const bytes = await this.gateway.downloadAttachment(this.id, message.id, attachment.id, signal);
      if (signal.aborted) return;
      const url = URL.createObjectURL(bytes);
      this.urls.set(url, setTimeout(() => {
        URL.revokeObjectURL(url);
        this.urls.delete(url);
      }, 30_000));
      const link = document.createElement('a');
      link.href = url;
      link.download = attachment.name;
      link.click();
    } catch (error) {
      this.report(error, 'download');
    } finally {
      this.patch({ downloading: null });
    }
  }
}
