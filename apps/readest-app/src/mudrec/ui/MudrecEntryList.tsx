import React from 'react';

import {
  ANSWER_LATE_MESSAGE,
  ANSWER_WAIT_LIMIT_MS,
  MENTOR_SLOW_AFTER_MS,
  RELAY_UNREACHABLE_MESSAGE,
  STATUS_LABEL,
} from '../messages';
import { SafeMarkdown } from '../markdown';
import {
  DIARY_ERROR_LABEL,
  DIARY_QUEUED_LABEL,
  DIARY_UNREACHABLE_LABEL,
  DIARY_WRITING_LABEL,
  MENTOR_RELAY_DOWN_LABEL,
  MENTOR_SLOW_TEXT,
  mentorQueuedCaption,
} from '../relayResult';
import type { MudrecEntry } from '../types';

import './mudrec.css';

const pendingCaption = (entry: MudrecEntry, now: number, relayUnreachable: boolean): string => {
  if (entry.diaryWrite?.state === 'writing') return DIARY_WRITING_LABEL;
  if (entry.mentor?.state === 'relay_down' || entry.mentor?.relayDown)
    return MENTOR_RELAY_DOWN_LABEL;
  if (entry.mentor?.state === 'queued_offline')
    return mentorQueuedCaption(entry.mentor.nextRetryAt);
  if (entry.mentor?.state === 'sent') {
    if (relayUnreachable) return MENTOR_RELAY_DOWN_LABEL;
    const sentAt = Date.parse(entry.mentor.sentAt ?? '');
    if (Number.isFinite(sentAt) && now - sentAt >= MENTOR_SLOW_AFTER_MS) return MENTOR_SLOW_TEXT;
    return STATUS_LABEL.pending;
  }
  if (entry.diaryWrite && entry.diaryWrite.state !== 'written') return '';
  if (entry.delivery !== 'sent') return STATUS_LABEL.pending;
  if (relayUnreachable) return RELAY_UNREACHABLE_MESSAGE;
  const created = Date.parse(entry.request.created_at);
  if (Number.isFinite(created) && now - created > ANSWER_WAIT_LIMIT_MS) return ANSWER_LATE_MESSAGE;
  return STATUS_LABEL.pending;
};

const diaryBadge = (entry: MudrecEntry): { text: string; tone: 'queued' | 'bad' } | null => {
  const write = entry.diaryWrite;
  if (!write || write.state === 'writing' || write.state === 'written') return null;
  if (write.state === 'queued') return { text: DIARY_QUEUED_LABEL, tone: 'queued' };
  if (write.state === 'error') return { text: DIARY_ERROR_LABEL, tone: 'bad' };
  return { text: DIARY_UNREACHABLE_LABEL, tone: 'bad' };
};

export const MudrecEntryList: React.FC<{
  entries: MudrecEntry[];
  now?: number;
  relayUnreachable?: boolean;
}> = ({ entries, now = Date.now(), relayUnreachable = false }) => {
  if (entries.length === 0) {
    return (
      <p className='mudrec-hint' style={{ padding: '24px 16px' }}>
        Пока нет запросов. Выделите текст и откройте «Мудрец».
      </p>
    );
  }
  return (
    <ul className='mudrec-list'>
      {entries.map((entry) => {
        const badge = diaryBadge(entry);
        const caption =
          entry.status === 'pending' || entry.diaryWrite?.state === 'writing'
            ? pendingCaption(entry, now, relayUnreachable)
            : '';
        return (
          <li
            key={entry.request.request_id}
            data-testid='mudrec-entry'
            data-request-id={entry.request.request_id}
            data-status={entry.status}
            className='mudrec-card'
          >
            <div className='mudrec-meta'>
              <span>{entry.request.command}</span>
              {badge && (
                <span className={`mudrec-badge mudrec-badge-${badge.tone}`}>{badge.text}</span>
              )}
              {!badge && entry.mentor?.state !== 'auth_error' && entry.status !== 'pending' && (
                <span className='mudrec-badge'>{STATUS_LABEL[entry.status]}</span>
              )}
            </div>
            <blockquote className='mudrec-quote mudrec-selectable' data-mudrec-selectable=''>
              «{entry.request.quote}»
            </blockquote>
            {entry.request.image?.data && (
              <img
                className='mudrec-thumb'
                alt={entry.request.image.alt || 'Отправленное изображение'}
                src={`data:${entry.request.image.mime};base64,${entry.request.image.thumb || entry.request.image.data}`}
              />
            )}
            {caption && (
              <div className='mudrec-waiting'>
                <i className='mudrec-dot' aria-hidden />
                <span>{caption}</span>
              </div>
            )}
            {entry.diaryWrite?.state === 'error' && entry.diaryWrite.detail && (
              <p role='alert' className='mudrec-error'>
                {entry.diaryWrite.detail}
              </p>
            )}
            {entry.request.thought && (
              <p className='mudrec-note'>Моя мысль: {entry.request.thought}</p>
            )}
            {entry.notice && (
              <p role='status' className='mudrec-note'>
                {entry.notice}
              </p>
            )}
            {entry.error && (
              <p role='alert' className='mudrec-error'>
                {entry.error}
              </p>
            )}
            {entry.answer && (
              <div className='mudrec-answer mudrec-selectable' data-mudrec-selectable=''>
                <SafeMarkdown source={entry.answer} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
};
