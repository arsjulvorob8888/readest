import React from 'react';

import {
  ANSWER_LATE_MESSAGE,
  ANSWER_WAIT_LIMIT_MS,
  RELAY_UNREACHABLE_MESSAGE,
  STATUS_LABEL,
} from '../messages';
import { SafeMarkdown } from '../markdown';
import type { MudrecEntry } from '../types';

import './mudrec.css';

const pendingCaption = (entry: MudrecEntry, now: number, relayUnreachable: boolean): string => {
  if (entry.delivery !== 'sent') return STATUS_LABEL.pending;
  if (relayUnreachable) return RELAY_UNREACHABLE_MESSAGE;
  const created = Date.parse(entry.request.created_at);
  if (Number.isFinite(created) && now - created > ANSWER_WAIT_LIMIT_MS) return ANSWER_LATE_MESSAGE;
  return STATUS_LABEL.pending;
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
      {entries.map((entry) => (
        <li
          key={entry.request.request_id}
          data-testid='mudrec-entry'
          data-request-id={entry.request.request_id}
          data-status={entry.status}
          className='mudrec-card'
        >
          <div className='mudrec-meta'>
            <span>{entry.request.command}</span>
            {entry.status !== 'pending' && (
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
          {entry.status === 'pending' && (
            <div className='mudrec-waiting'>
              <i className='mudrec-dot' aria-hidden />
              <span>{pendingCaption(entry, now, relayUnreachable)}</span>
            </div>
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
      ))}
    </ul>
  );
};
