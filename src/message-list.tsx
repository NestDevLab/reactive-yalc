import { Component, createRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { ConversationMessage } from './conversation.js';
import type { ChatMessage, ChatMessageState } from './chat-gateway.js';

export interface MessageListLabels {
  loadOlder: string;
  loadingOlder: string;
  jumpToLatest: string;
  empty?: string;
  messageStates: Record<ChatMessageState, string>;
  newMessages?: (count: number) => string;
}

export interface MessageListProps {
  transcriptRef: RefObject<HTMLDivElement | null>;
  messages: readonly ChatMessage[];
  resolveAuthor: (authorId: string) => ReactNode;
  formatTime?: (createdAt: string) => ReactNode;
  renderBody?: (message: ChatMessage) => ReactNode;
  renderActions?: (message: ChatMessage) => ReactNode;
  viewerId?: string;
  hasOlder: boolean;
  onLoadOlder: () => void;
  historyState?: 'idle' | 'loading' | 'error';
  historyError?: string;
  labels: MessageListLabels;
}

function messageKey(message: ChatMessage) {
  return message.clientMessageId ? `client:${message.clientMessageId}` : `message:${message.id}`;
}

function nearBottom(transcript: HTMLElement) {
  return transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 24;
}

type TranscriptSnapshot = {
  following: boolean;
  anchor?: { key: string; top: number };
};

/** Renders inside the scrollable transcript of a ConversationSurface. */
export class MessageList extends Component<MessageListProps, {
  showJump: boolean;
  announcement: string;
  announcementId: number;
}> {
  state = { showJump: false, announcement: '', announcementId: 0 };
  private list = createRef<HTMLDivElement>();
  private transcript: HTMLElement | null = null;

  componentDidMount() {
    // The parent transcript ref may be attached after this descendant's layout lifecycle.
    this.transcript = this.props.transcriptRef.current ?? this.list.current?.parentElement ?? null;
    this.transcript?.addEventListener('scroll', this.onScroll, { passive: true });
    this.jumpToLatest();
  }

  componentWillUnmount() {
    this.transcript?.removeEventListener('scroll', this.onScroll);
  }

  getSnapshotBeforeUpdate(): TranscriptSnapshot | null {
    if (!this.transcript || !this.list.current) return null;
    if (nearBottom(this.transcript)) return { following: true };
    const top = this.transcript.getBoundingClientRect().top;
    const visible = Array.from(this.list.current.children).find((row) => row.getBoundingClientRect().bottom > top);
    const key = visible?.getAttribute('data-message-key');
    return {
      following: false,
      anchor: key && visible ? { key, top: visible.getBoundingClientRect().top - top } : undefined,
    };
  }

  componentDidUpdate(previous: MessageListProps, _state: typeof this.state, snapshot: TranscriptSnapshot | null) {
    if (!this.transcript || !snapshot) return;
    if (snapshot.following) {
      this.transcript.scrollTop = this.transcript.scrollHeight;
    } else if (snapshot.anchor) {
      const row = Array.from(this.list.current?.children ?? [])
        .find((item) => item.getAttribute('data-message-key') === snapshot.anchor?.key);
      if (row) this.transcript.scrollTop +=
        row.getBoundingClientRect().top - this.transcript.getBoundingClientRect().top - snapshot.anchor.top;
    }
    this.onScroll();
    if (previous.messages === this.props.messages || !this.props.labels.newMessages) return;
    const previousKeys = new Set(previous.messages.map(messageKey));
    let lastKnown = this.props.messages.length - 1;
    while (lastKnown >= 0 && !previousKeys.has(messageKey(this.props.messages[lastKnown]))) lastKnown--;
    const added = lastKnown < 0 && previous.messages.length ? 0 : this.props.messages.length - lastKnown - 1;
    if (added) {
      const announcement = this.props.labels.newMessages(added);
      this.setState(({ announcementId }) => ({ announcement, announcementId: announcementId + 1 }));
    }
  }

  private onScroll = () => {
    if (!this.transcript) return;
    const showJump = !nearBottom(this.transcript);
    if (showJump !== this.state.showJump) this.setState({ showJump });
  };

  private jumpToLatest = () => {
    if (!this.transcript) return;
    this.transcript.scrollTop = this.transcript.scrollHeight;
    this.onScroll();
  };

  render() {
    const {
      messages, resolveAuthor, formatTime, renderBody, renderActions, viewerId, hasOlder, onLoadOlder,
      historyState, historyError, labels,
    } = this.props;
    const loading = historyState === 'loading';
    return (
      <>
        {hasOlder && (
          <button type="button" className="ryl-chat-load-older" aria-disabled={loading} onClick={() => {
            if (!loading) onLoadOlder();
          }}>{loading ? labels.loadingOlder : labels.loadOlder}</button>
        )}
        {historyError && <p role="alert">{historyError}</p>}
        <div className="ryl-chat-message-list" ref={this.list}>
          {!messages.length && labels.empty && <p>{labels.empty}</p>}
          {messages.map((message) => (
            <ConversationMessage
              key={messageKey(message)}
              data-message-key={messageKey(message)}
              data-message-state={message.state}
              alignment={message.authorId === viewerId && message.role === 'user' ? 'end' : 'start'}
              metadata={(
                <div className="ryl-chat-message-meta">
                  {resolveAuthor(message.authorId)}
                  {formatTime && <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>}
                  {message.state && message.state !== 'posted' && <span>{labels.messageStates[message.state]}</span>}
                </div>
              )}
              actions={renderActions?.(message)}
            >
              {renderBody ? renderBody(message) : <div className="ryl-chat-text">{message.text}</div>}
            </ConversationMessage>
          ))}
        </div>
        <div className="ryl-chat-announcement" role="status" aria-atomic="true">
          <span key={this.state.announcementId}>{this.state.announcement}</span>
        </div>
        {this.state.showJump && (
          <button type="button" className="ryl-chat-jump" onClick={() => {
            this.transcript?.focus({ preventScroll: true });
            this.jumpToLatest();
          }}>{labels.jumpToLatest}</button>
        )}
      </>
    );
  }
}
