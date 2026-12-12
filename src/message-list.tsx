import { Component, createRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { ConversationMessage } from './conversation.js';
import type { ChatMessage, ChatMessageState } from './chat-gateway.js';
import type { ChatReadingPosition } from './chat-state-store.js';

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
  restorePosition?: ChatReadingPosition | null;
  onReadingPositionChange?: (position: ChatReadingPosition | null) => void;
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
  focusTranscript: boolean;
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
  private loadOlderButton = createRef<HTMLButtonElement>();
  private transcript: HTMLElement | null = null;
  private lastScrollTop = 0;
  private restoredPosition?: ChatReadingPosition | null;

  private visibleRow(top: number) {
    return Array.from(this.list.current?.children ?? [])
      .find((row) => row.getBoundingClientRect().bottom > top && row.hasAttribute('data-message-key'));
  }

  private restoreReadingPosition() {
    const { restorePosition } = this.props;
    if (!this.transcript || restorePosition === undefined || restorePosition === this.restoredPosition) return false;
    if (restorePosition === null) {
      this.transcript.scrollTop = this.transcript.scrollHeight;
    } else {
      const row = Array.from(this.list.current?.children ?? [])
        .find((item) => item.getAttribute('data-reading-message-id') === restorePosition.messageId);
      if (!row) return false;
      this.moveToAnchor(row, restorePosition.offset);
    }
    this.restoredPosition = restorePosition;
    return true;
  }

  private moveToAnchor(row: Element, offset: number) {
    if (this.transcript) this.transcript.scrollTop +=
      row.getBoundingClientRect().top - this.transcript.getBoundingClientRect().top - offset;
  }

  componentDidMount() {
    // The parent transcript ref may be attached after this descendant's layout lifecycle.
    this.transcript = this.props.transcriptRef.current ?? this.list.current?.parentElement ?? null;
    this.transcript?.addEventListener('scroll', this.onScroll, { passive: true });
    if (this.transcript && !this.restoreReadingPosition()) {
      this.transcript.scrollTop = this.transcript.scrollHeight;
    }
    this.updateScrollState();
  }

  componentWillUnmount() {
    this.transcript?.removeEventListener('scroll', this.onScroll);
  }

  getSnapshotBeforeUpdate(): TranscriptSnapshot | null {
    if (!this.transcript || !this.list.current) return null;
    const button = this.loadOlderButton.current;
    const root = button?.getRootNode();
    const focusTranscript = !this.props.hasOlder && !!root && 'activeElement' in root && root.activeElement === button;
    if (nearBottom(this.transcript)) return { following: true, focusTranscript };
    const top = this.transcript.getBoundingClientRect().top;
    const visible = this.visibleRow(top);
    const key = visible?.getAttribute('data-message-key');
    return {
      following: false,
      focusTranscript,
      anchor: key && visible ? { key, top: visible.getBoundingClientRect().top - top } : undefined,
    };
  }

  componentDidUpdate(previous: MessageListProps, _state: typeof this.state, snapshot: TranscriptSnapshot | null) {
    if (!this.transcript || !snapshot) return;
    if (snapshot.focusTranscript) this.transcript.focus({ preventScroll: true });
    if (this.props.restorePosition === undefined) this.restoredPosition = undefined;
    if (!this.restoreReadingPosition()) {
      if (snapshot.following) {
        this.transcript.scrollTop = this.transcript.scrollHeight;
      } else if (snapshot.anchor) {
        const row = Array.from(this.list.current?.children ?? [])
          .find((item) => item.getAttribute('data-message-key') === snapshot.anchor?.key);
        if (row) this.moveToAnchor(row, snapshot.anchor.top);
      }
    }
    this.updateScrollState();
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

  private updateScrollState() {
    if (!this.transcript) return;
    this.lastScrollTop = this.transcript.scrollTop;
    const showJump = !nearBottom(this.transcript);
    if (showJump !== this.state.showJump) this.setState({ showJump });
  }

  private onScroll = () => {
    const transcript = this.transcript;
    if (!transcript || transcript.scrollTop === this.lastScrollTop) return;
    this.updateScrollState();
    const onChange = this.props.onReadingPositionChange;
    if (!onChange || transcript.clientHeight === 0) return;
    if (nearBottom(transcript)) {
      onChange(null);
      return;
    }
    const top = transcript.getBoundingClientRect().top;
    const row = this.visibleRow(top);
    const messageId = row?.getAttribute('data-reading-message-id');
    if (row && messageId != null) onChange({ messageId, offset: row.getBoundingClientRect().top - top });
  };

  private jumpToLatest = () => {
    if (!this.transcript) return;
    this.transcript.scrollTop = this.transcript.scrollHeight;
    this.updateScrollState();
    this.props.onReadingPositionChange?.(null);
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
          <button ref={this.loadOlderButton} type="button" className="ryl-chat-load-older" aria-disabled={loading} onClick={() => {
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
              data-reading-message-id={this.props.onReadingPositionChange || this.props.restorePosition
                ? 'local' in message ? undefined : message.id
                : undefined}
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
