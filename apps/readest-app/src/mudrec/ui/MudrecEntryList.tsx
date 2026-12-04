import React from 'react';

import { STATUS_LABEL } from '../messages';
import { SafeMarkdown } from '../markdown';
import type { MudrecEntry } from '../types';

import './mudrec.css';

export const MudrecEntryList: React.FC<{ entries: MudrecEntry[] }> = ({ entries }) => {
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
          data-status={entry.status}
          className='mudrec-card'
        >
          <div className='mudrec-meta'>
            <span>{entry.request.command}</span>
            {entry.status !== 'pending' && (
              <span className='mudrec-badge'>{STATUS_LABEL[entry.status]}</span>
            )}
          </div>
          <blockquote className='mudrec-quote'>«{entry.request.quote}»</blockquote>
          {entry.status === 'pending' && (
            <div className='mudrec-waiting'>
              <i className='mudrec-dot' aria-hidden />
              {STATUS_LABEL.pending}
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
            <div className='mudrec-answer'>
              <SafeMarkdown source={entry.answer} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
};
