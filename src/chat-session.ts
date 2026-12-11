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

function validateFiles(files: readonly File[], limits: AttachmentLimits, capabilities: ChatProviderCapabilities): AttachmentIssue | undefined {
  if (files.length > limits.maxCount) return 'count';
  if (files.some((file) => file.size > limits.maxFileBytes)) return 'file-size';
  if (files.reduce((total, file) => total + file.size, 0) > limits.maxTotalBytes) return 'total-size';
  if (files.some((file) => file.type.startsWith('image/')
    ? !capabilities.imageMediaTypes.includes(file.type)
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
type DraftState = { text: string; attachments: readonly { id: number; file: File }[] };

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
  attachmentIssue?: AttachmentIssue;
  error?: ChatOperation | 'session-expired' | 'forbidden';
};

const emptyDraft: DraftState = { text: '', attachments: [] };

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
  private retry?: { draft: DraftState; request: ChatSendRequest<Context> };
  private urls = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private gateway: ChatGateway<Context>,
    private id: string,
    private options: () => SessionOptions<Context>,
    private update: (state: SessionState) => void,
  ) {}

  dispose() {
    this.scope.abort();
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

  private deny(code: 'session-expired' | 'forbidden', operation: ChatOperation) {
    this.patch({ ...initialChatState, attachmentIssue: undefined, error: code });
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
    const retry = this.retry;
    if (retry && messages.some((message) => !isLocal(message)
      && message.clientMessageId === retry.request.clientMessageId)) {
      this.retry = undefined;
      this.patch({
        messages,
        draft: this.state.draft === retry.draft ? emptyDraft : this.state.draft,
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

  edit(draft: DraftState) {
    const retryId = this.retry?.request.clientMessageId;
    this.retry = undefined;
    this.patch({
      draft,
      messages: retryId ? this.state.messages.filter((message) => !isLocal(message) || message.clientMessageId !== retryId)
        : this.state.messages,
      attachmentIssue: undefined,
      error: this.state.error === 'send' ? undefined : this.state.error,
    });
  }

  addFiles(files: readonly File[]) {
    const { draft, view } = this.state;
    const limits = this.options().attachmentLimits;
    if (!files.length || !view || view.permissions?.write === false || !limits) return;
    const combined = [...draft.attachments.map(({ file }) => file), ...files];
    const attachmentIssue = validateFiles(combined, limits, view.capabilities);
    if (attachmentIssue) this.patch({ attachmentIssue });
    else this.edit({
      ...draft,
      attachments: [...draft.attachments, ...files.map((file) => ({ file, id: ++this.nextAttachmentId }))],
    });
  }

  async send() {
    const { draft, view, sending } = this.state;
    if (!view?.connected || view.permissions?.write === false || sending || this.scope.signal.aborted) return;
    const { text } = draft;
    const attachments = draft.attachments.map(({ file }) => file);
    if (!text.trim() && !attachments.length) return;
    const limits = this.options().attachmentLimits;
    if (attachments.length) {
      const issue = limits ? validateFiles(attachments, limits, view.capabilities) : 'media-type';
      if (issue) {
        this.patch({ attachmentIssue: issue });
        return;
      }
    }
    this.patch({ sending: true, error: undefined, attachmentIssue: undefined });
    const signal = this.scope.signal;
    const options = this.options();
    let request = this.retry?.draft === draft ? this.retry.request : undefined;
    let optimistic: SessionMessage | undefined;
    try {
      if (!request) {
        const payload = { text, attachments };
        const clientMessageId = options.createClientMessageId?.() ?? clientId();
        // Context is best effort. The adapter can bound capture time independently.
        const context = options.prepareDraft
          ? await Promise.resolve().then(() => options.prepareDraft!(payload, signal)).catch(() => undefined)
          : undefined;
        request = { ...payload, clientMessageId, ...(context !== undefined && { context }) };
      }
      if (signal.aborted || this.state.view?.permissions?.write === false || !this.state.view?.connected) return;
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
      if (signal.aborted) return;
      this.retry = undefined;
      // A stream upsert may already have supplied a fresher canonical message.
      const canonical = this.canonicalFor(request.clientMessageId);
      this.patch({
        draft: this.state.draft === draft ? emptyDraft : this.state.draft,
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
        if (this.state.draft === draft) this.patch({ draft: emptyDraft });
        return;
      }
      if (request && this.state.draft === draft) this.retry = { draft, request };
      if (optimistic) {
        const failed: SessionMessage = { ...optimistic, state: code === 'rejected' ? 'failed' : 'uncertain' };
        this.patch({ messages: mergeMessages(this.state.messages, [failed]) });
      }
      this.report(error, 'send');
    } finally {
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
