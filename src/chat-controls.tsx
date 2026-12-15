import { useId, useRef } from 'react';
import type { ClipboardEvent, DragEvent, FormEvent, KeyboardEvent, ReactNode } from 'react';
import type { ChatActivity } from './chat-gateway.js';

export type StatusTone = 'neutral' | 'positive' | 'warning' | 'critical';

export interface StatusBadgeProps {
  label: string;
  tone?: StatusTone;
  icon?: ReactNode;
}

export function StatusBadge({ label, tone = 'neutral', icon }: StatusBadgeProps) {
  return (
    <span className="ryl-status-badge" data-tone={tone}>
      {icon != null && <span aria-hidden="true">{icon}</span>}
      {label}
    </span>
  );
}

const activityTones: Record<ChatActivity, StatusTone> = {
  connected: 'positive',
  working: 'neutral',
  'awaiting-approval': 'warning',
  sending: 'neutral',
  unavailable: 'critical',
};

export function ChatActivityBadge({ activity, labels }: {
  activity: ChatActivity;
  labels: Record<ChatActivity, string>;
}) {
  return (
    <span data-activity={activity} role="status" aria-atomic="true">
      <StatusBadge label={labels[activity]} tone={activityTones[activity]} />
    </span>
  );
}

export interface Participant {
  id: string;
  label: string;
  secondaryLabel?: string;
  avatar?: ReactNode;
  status?: StatusBadgeProps;
}

export interface ParticipantListProps {
  label: string;
  participants: readonly Participant[];
}

export function ParticipantList({ label, participants }: ParticipantListProps) {
  return (
    <ul className="ryl-participant-list" aria-label={label} role="list">
      {participants.map(({ id, label, secondaryLabel, avatar, status }) => (
        <li key={id} className="ryl-participant">
          {avatar != null && <span aria-hidden="true">{avatar}</span>}
          <span>
            <span>{label}</span>
            {secondaryLabel && <small className="ryl-participant-detail">{secondaryLabel}</small>}
          </span>
          {status && <StatusBadge {...status} />}
        </li>
      ))}
    </ul>
  );
}

export interface ComposerLabels {
  input: string;
  placeholder?: string;
  send: string;
  attach?: string;
}

export interface ComposerProps {
  labels: ComposerLabels;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  canSubmit: boolean;
  error?: string;
  busy?: boolean;
  disabled?: boolean;
  enterKey?: 'send' | 'newline' | 'modifier';
  actions?: ReactNode;
  attachments?: ReactNode;
  accept?: string;
  onFiles?: (files: readonly File[]) => void;
}

export function Composer({
  labels, value, onChange, onSubmit, canSubmit, error, busy, disabled, enterKey,
  actions, attachments, accept, onFiles,
}: ComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const allowSubmit = canSubmit && !busy && !disabled;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!allowSubmit) return;
    input.current?.focus();
    onSubmit();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const mode = enterKey ?? (window.matchMedia?.('(pointer: coarse)').matches ? 'newline' : 'send');
    const modifier = event.ctrlKey !== event.metaKey;
    if (event.shiftKey || event.altKey || mode === 'newline') return;
    if (mode === 'modifier' ? !modifier : event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (!event.repeat && allowSubmit) event.currentTarget.form?.requestSubmit();
  }

  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (!onFiles || disabled || !event.clipboardData.files.length) return;
    onFiles(Array.from(event.clipboardData.files));
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
  }

  function dragOver(event: DragEvent) {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault();
  }

  function drop(event: DragEvent) {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    if (!disabled) onFiles?.(Array.from(event.dataTransfer.files));
  }

  return (
    <form className="ryl-chat-composer" onSubmit={submit} onDragOver={dragOver} onDrop={drop} aria-busy={busy}>
      {attachments}
      <textarea
        ref={input}
        aria-label={labels.input}
        aria-describedby={error ? errorId : undefined}
        placeholder={labels.placeholder}
        rows={2}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={paste}
      />
      <div className="ryl-chat-controls">
        {onFiles && labels.attach && (
          <>
            <input ref={picker} type="file" multiple hidden disabled={disabled} accept={accept}
              onChange={(event) => {
                onFiles(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = '';
              }}
            />
            <button type="button" disabled={disabled} onClick={() => picker.current?.click()}>{labels.attach}</button>
          </>
        )}
        <button type="submit" disabled={!allowSubmit}>{labels.send}</button>
        {actions}
      </div>
      {error && <div role="alert" id={errorId}>{error}</div>}
    </form>
  );
}
