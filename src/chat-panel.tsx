import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { ChatActivityBadge, Composer } from './chat-controls.js';
import type { ComposerLabels, ComposerProps } from './chat-controls.js';
import type { ChatActivity, ChatDraft, ChatGateway, ChatMessage } from './chat-gateway.js';
import { ChatSession, initialChatState } from './chat-session.js';
import type { AttachmentIssue, AttachmentLimits, ChatAccessHandler, ChatOperation } from './chat-session.js';
import type { ChatStateStore } from './chat-state-store.js';
import { ConversationSurface } from './conversation.js';
import { MessageList } from './message-list.js';
import type { MessageListLabels } from './message-list.js';

export interface ChatPanelLabels extends MessageListLabels, ComposerLabels {
  panel: string;
  transcript: string;
  unknownAuthor: string;
  activity: Record<ChatActivity, string>;
  connecting?: string;
  reconnect: string;
  stop: string;
  stopping: string;
  removeAttachment: (name: string) => string;
  downloadAttachment: (name: string) => string;
  downloadingAttachment: (name: string) => string;
  attachmentIssues: Record<AttachmentIssue, string>;
  reattachAttachment?: (name: string) => string;
  retryUnavailable?: string;
  sendAsNewMessage?: string;
  errors: Record<ChatOperation | 'session-expired' | 'forbidden', string>;
}

export type ChatPanelProps<Context = unknown> = Omit<HTMLAttributes<HTMLElement>, 'children'> & {
  gateway: ChatGateway<Context>;
  conversationId: string;
  /** Change this opaque key when the authenticated identity or grant changes. */
  sessionKey: string;
  /** Share the same store between surfaces that display this conversation. */
  stateStore?: ChatStateStore;
  /** False for an inactive surface kept mounted by the host. Defaults to true. */
  stateActive?: boolean;
  labels: ChatPanelLabels;
  attachmentLimits?: AttachmentLimits;
  pageSize?: number;
  enterKey?: ComposerProps['enterKey'];
  createClientMessageId?: () => string;
  prepareDraft?: (draft: ChatDraft, signal: AbortSignal) => Promise<Context | undefined>;
  onSessionExpired?: ChatAccessHandler;
  onForbidden?: ChatAccessHandler;
  formatTime?: (createdAt: string) => ReactNode;
  renderMarkdown?: (text: string, message: ChatMessage) => ReactNode;
  headerActions?: ReactNode;
};

function AttachmentPreview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file.type.startsWith('image/')) return;
    const url = URL.createObjectURL(file);
    setUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return url ? <img src={url} alt="" className="ryl-chat-preview" /> : null;
}

function ChatPanelSession<Context>({
  gateway, conversationId, sessionKey, stateStore, stateActive = true, labels, attachmentLimits, pageSize, enterKey,
  createClientMessageId, prepareDraft, onSessionExpired, onForbidden, formatTime, renderMarkdown,
  headerActions, className, ...props
}: ChatPanelProps<Context>) {
  const transcript = useRef<HTMLDivElement>(null);
  const session = useRef<ChatSession<Context>>(null);
  const [state, setState] = useState(initialChatState);
  const options = useRef({ attachmentLimits, pageSize, createClientMessageId, prepareDraft, onSessionExpired, onForbidden });
  useLayoutEffect(() => {
    options.current = { attachmentLimits, pageSize, createClientMessageId, prepareDraft, onSessionExpired, onForbidden };
  });
  useLayoutEffect(() => {
    const persistence = stateStore && { store: stateStore, key: { conversationId, sessionKey } };
    const current = new ChatSession(gateway, conversationId, () => options.current, setState, persistence);
    session.current = current;
    void current.connect();
    return () => {
      current.dispose();
      session.current = null;
    };
  }, [gateway, conversationId, sessionKey, stateStore]);
  useLayoutEffect(() => {
    session.current?.setPersistenceActive(stateActive);
  }, [gateway, conversationId, sessionKey, stateStore, stateActive]);
  useEffect(() => {
    session.current?.restoreOlderPosition();
  }, [state]);

  const { view, draft, error, downloading } = state;
  const denied = error === 'session-expired' || error === 'forbidden';
  const canWrite = Boolean(view?.connected && view.permissions?.write !== false);
  const attachmentSupport = attachmentLimits && view && view.permissions?.write !== false
    && (view.capabilities.acceptsFiles || view.capabilities.imageMediaTypes.length > 0);
  const canStop = Boolean(canWrite && view?.capabilities.canInterrupt && view.activeTurnId);
  const sending = state.sending || Boolean(draft.submissionPending);
  const activity: ChatActivity = sending ? 'sending'
    : view?.connected ? view.activity : 'unavailable';
  const historyError = error === 'history' ? labels.errors.history : undefined;
  const composerError = state.attachmentIssue ? labels.attachmentIssues[state.attachmentIssue]
    : draft.retryUnavailable ? labels.retryUnavailable
      ?? 'This message may have been sent. Check the conversation before sending it again.'
    : error === 'send' ? labels.errors.send : undefined;
  const canSend = canWrite && Boolean(draft.text.trim() || draft.attachments.length)
    && draft.attachments.every(({ file }) => file);

  function edit(text: string) {
    session.current?.edit({ ...draft, text });
  }

  function removeFile(id: number) {
    session.current?.edit({ ...draft, attachments: draft.attachments.filter((item) => item.id !== id) });
  }

  return (
    <ConversationSurface
      {...props}
      className={['ryl-chat', className].filter(Boolean).join(' ')}
      label={labels.panel}
      transcriptLabel={labels.transcript}
      transcriptRef={transcript}
      header={(
        <div className="ryl-chat-header">
          <h2>{view?.title ?? labels.panel}</h2>
          {!denied && headerActions}
          {!view && !error && !state.canReconnect && labels.connecting
            ? <span role="status" aria-atomic="true">{labels.connecting}</span>
            : <ChatActivityBadge activity={activity} labels={labels.activity} />}
          {state.canReconnect && (
            <button type="button" onClick={() => void session.current?.connect()}>{labels.reconnect}</button>
          )}
        </div>
      )}
      status={error && error !== 'history' && error !== 'send' ? <div role="alert">{labels.errors[error]}</div> : undefined}
      composer={denied ? undefined : (
        <Composer
          labels={labels}
          value={draft.text}
          onChange={edit}
          onSubmit={() => void session.current?.send()}
          canSubmit={canSend && !draft.retryUnavailable}
          busy={sending}
          disabled={view?.permissions?.write === false}
          error={composerError}
          enterKey={enterKey}
          onFiles={attachmentSupport ? (files) => session.current?.addFiles(files) : undefined}
          accept={attachmentSupport && !view.capabilities.acceptsFiles
            ? view.capabilities.imageMediaTypes.join(',') : undefined}
          attachments={draft.attachments.length > 0 && (
            <ul className="ryl-chat-attachments" role="list">
              {draft.attachments.map(({ file, id, metadata: { name } }) => (
                <li key={id}>
                  {file && <AttachmentPreview file={file} />}
                  <span>{file ? name : labels.reattachAttachment?.(name) ?? `Select file again: ${name}`}</span>
                  <button type="button" onClick={() => removeFile(id)}>{labels.removeAttachment(name)}</button>
                </li>
              ))}
            </ul>
          )}
          actions={(
            <>
              {draft.retryUnavailable && (
                <button type="button" disabled={!canSend || sending} onClick={() => void session.current?.send(true)}>
                  {labels.sendAsNewMessage ?? 'Send as new message'}
                </button>
              )}
              {canStop && (
                <button type="button" disabled={state.interrupting} onClick={() => void session.current?.stop()}>
                  {state.interrupting ? labels.stopping : labels.stop}
                </button>
              )}
            </>
          )}
        />
      )}
    >
      {view && (
        <MessageList
          key={conversationId}
          transcriptRef={transcript}
          messages={state.messages}
          viewerId={view.viewerId}
          restorePosition={state.restorePosition}
          onReadingPositionChange={stateStore && ((position) => session.current?.recordReadingPosition(position))}
          hasOlder={state.olderCursor !== null}
          historyState={state.loadingOlder ? 'loading' : historyError ? 'error' : 'idle'}
          historyError={historyError}
          onLoadOlder={() => void session.current?.loadOlder()}
          resolveAuthor={(id) => {
            const author = view.participants.find((participant) => participant.id === id);
            return author && author.secondaryLabel ? <span>{author.label} · {author.secondaryLabel}</span>
              : author?.label ?? labels.unknownAuthor;
          }}
          formatTime={formatTime}
          renderBody={(message) => (
            <>
              {renderMarkdown ? renderMarkdown(message.text, message) : <div className="ryl-chat-text">{message.text}</div>}
              {Boolean(message.attachments?.length) && (
                <ul className="ryl-chat-attachments" role="list">
                  {message.attachments?.map((attachment) => {
                    const active = downloading?.messageId === message.id && downloading.attachmentId === attachment.id;
                    return (
                      <li key={attachment.id}>
                        <span>{attachment.name}</span>
                        {view.capabilities.canDownloadAttachments && !('local' in message) && (
                          <button type="button" disabled={downloading !== null}
                            onClick={() => void session.current?.download(message, attachment)}>
                            {active ? labels.downloadingAttachment(attachment.name) : labels.downloadAttachment(attachment.name)}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
          labels={labels}
        />
      )}
    </ConversationSurface>
  );
}

export function ChatPanel<Context>(props: ChatPanelProps<Context>) {
  const { conversationId, sessionKey, gateway, stateStore } = props;
  const [identity, setIdentity] = useState({ gateway, stateStore, generation: 0 });
  if (identity.gateway !== gateway || identity.stateStore !== stateStore) {
    setIdentity({ gateway, stateStore, generation: identity.generation + 1 });
  }
  return <ChatPanelSession key={JSON.stringify([conversationId, sessionKey, identity.generation])} {...props} />;
}
