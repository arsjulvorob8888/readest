import React, { useRef, useState } from 'react';

import {
  ANSWER_LATE_MESSAGE,
  ANSWER_WAIT_LIMIT_MS,
  MENTOR_SLOW_AFTER_MS,
  RELAY_UNREACHABLE_MESSAGE,
  STATUS_LABEL,
} from '../messages';
import { SafeMarkdown } from '../markdown';
import { cardLead, shortQuote } from '../cardIndex';
import { commandById } from '../commands';
import {
  ANSWER_DIARY_QUEUED_LABEL,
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

const DIARY_COMMAND = commandById('diary')?.label ?? 'В дневник';

/** Жест выделения не должен всплывать в перетаскивание боковой панели. */
const keepSelectionGesture = (node: HTMLElement | null) => {
  if (!node || node.dataset['mudrecGesture'] === '1') return;
  node.dataset['mudrecGesture'] = '1';
  node.addEventListener('pointerdown', (event) => event.stopPropagation());
};

const queueText = (fallback: string, message?: string): string => {
  if (!message) return fallback;
  if (message.startsWith('В очереди')) return message;
  return `В очереди: ${message}`;
};

const diaryBadge = (entry: MudrecEntry): { text: string; tone: 'queued' | 'bad' } | null => {
  const write = entry.diaryWrite;
  if (!write || write.state === 'writing' || write.state === 'written') return null;
  if (write.state === 'queued')
    return { text: queueText(DIARY_QUEUED_LABEL, write.detail), tone: 'queued' };
  if (write.state === 'error') return { text: DIARY_ERROR_LABEL, tone: 'bad' };
  return { text: DIARY_UNREACHABLE_LABEL, tone: 'bad' };
};

export interface CardEditFields {
  quote: string;
  thought: string;
  answer: string;
}

export const MudrecEntryList: React.FC<{
  entries: MudrecEntry[];
  now?: number;
  relayUnreachable?: boolean;
  onSaveDiary?: (requestId: string, options?: { force?: boolean }) => Promise<void>;
  onRetryMentor?: (requestId: string) => void;
  onUpdate?: (requestId: string, fields: CardEditFields) => void;
  onDelete?: (requestId: string) => void;
  onSynthesize?: (requestId: string) => void;
  onSynthesizeTopic?: (requestId: string) => void;
}> = ({
  entries,
  now = Date.now(),
  relayUnreachable = false,
  onSaveDiary,
  onRetryMentor,
  onUpdate,
  onDelete,
  onSynthesize,
  onSynthesizeTopic,
}) => {
  const [savingId, setSavingId] = useState<string | null>(null);
  const savingRef = useRef(new Set<string>());
  const beginSave = (id: string, options?: { force?: boolean }) => {
    if (savingRef.current.has(id)) return;
    savingRef.current.add(id);
    setSavingId(id);
    const task = options ? onSaveDiary?.(id, options) : onSaveDiary?.(id);
    void Promise.resolve(task).finally(() => {
      savingRef.current.delete(id);
      setSavingId((current) => (current === id ? null : current));
    });
  };
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [draft, setDraft] = useState<CardEditFields>({ quote: '', thought: '', answer: '' });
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
        const diaryCommand = entry.request.command === DIARY_COMMAND;
        const saved = !diaryCommand ? entry.answerDiary : undefined;
        const saveBadge =
          saved?.state === 'written'
            ? STATUS_LABEL.diary
            : saved?.state === 'queued'
              ? queueText(ANSWER_DIARY_QUEUED_LABEL, saved.message)
              : null;
        const retryQueued = badge?.tone === 'queued' || saved?.state === 'queued';
        const showSaveButton = !diaryCommand && !saveBadge;
        const written =
          saved?.state === 'written' ||
          (diaryCommand && (entry.diaryWrite?.state === 'written' || entry.status === 'diary'));
        const lead = cardLead(entry.request.quote, entry.request.thought);
        const id = entry.request.request_id;
        const editing = editingId === id;
        const statusText =
          badge ||
          entry.mentor?.state === 'auth_error' ||
          entry.mentor?.state === 'error' ||
          entry.status === 'pending'
            ? null
            : !diaryCommand && (entry.status === 'diary' || saveBadge)
              ? null
              : STATUS_LABEL[entry.status];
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
              <span className='mudrec-command'>{entry.request.command}</span>
              {entry.edited && <span className='mudrec-edited'>изменено</span>}
              <span className='mudrec-card-tools'>
                <button
                  type='button'
                  className='mudrec-readd'
                  data-testid='mudrec-synthesize'
                  onClick={() => onSynthesize?.(id)}
                >
                  Синтез
                </button>
                <button
                  type='button'
                  className='mudrec-readd'
                  data-testid='mudrec-synthesize-topic'
                  onClick={() => onSynthesizeTopic?.(id)}
                >
                  Синтез с темой…
                </button>
                <button
                  type='button'
                  className='mudrec-icon-btn'
                  title='Редактировать'
                  aria-label='Редактировать'
                  onClick={() => {
                    setConfirmId(null);
                    setEditingId(id);
                    setDraft({
                      quote: entry.request.quote,
                      thought: entry.request.thought,
                      answer: entry.answer ?? '',
                    });
                  }}
                >
                  <svg width='14' height='14' viewBox='0 0 16 16' aria-hidden>
                    <path
                      d='M11.2 1.8l3 3L5.2 13.8H2.2v-3L11.2 1.8z'
                      fill='none'
                      stroke='currentColor'
                      strokeWidth='1.4'
                    />
                  </svg>
                </button>
                <button
                  type='button'
                  className='mudrec-icon-btn'
                  title='Удалить карточку'
                  aria-label='Удалить карточку'
                  onClick={() => {
                    setEditingId(null);
                    setConfirmId(id);
                  }}
                >
                  <svg width='14' height='14' viewBox='0 0 16 16' aria-hidden>
                    <path
                      d='M3 4h10M6 4V2.5h4V4M4.5 4l.7 9h5.6l.7-9'
                      fill='none'
                      stroke='currentColor'
                      strokeWidth='1.4'
                    />
                  </svg>
                </button>
              </span>
              <span className='mudrec-meta-side'>
                {statusText && <span className='mudrec-badge'>{statusText}</span>}
                {badge && (
                  <span className={`mudrec-badge mudrec-badge-${badge.tone}`}>{badge.text}</span>
                )}
                {saveBadge && (
                  <span
                    className={
                      saved?.state === 'queued'
                        ? 'mudrec-badge mudrec-badge-queued'
                        : 'mudrec-badge'
                    }
                  >
                    {saveBadge}
                  </span>
                )}
                {entry.mentor?.state === 'error' && (
                  <button
                    type='button'
                    className='mudrec-diary-btn mudrec-retry'
                    data-testid='mudrec-retry-mentor'
                    onClick={() => onRetryMentor?.(id)}
                  >
                    Повторить
                  </button>
                )}
                {retryQueued && (
                  <button
                    type='button'
                    className='mudrec-diary-btn mudrec-retry'
                    data-testid='mudrec-retry-diary'
                    title='Отправить запись в дневник ещё раз'
                    aria-busy={savingId === id}
                    disabled={savingId === id}
                    onClick={() => beginSave(id)}
                  >
                    {savingId === id ? <i className='mudrec-dot' aria-hidden /> : null}
                    Повторить сейчас
                  </button>
                )}
                {showSaveButton && (
                  <button
                    type='button'
                    className='mudrec-diary-btn'
                    data-testid='mudrec-save-diary'
                    aria-label='Записать ответ в дневник'
                    disabled={
                      entry.status === 'pending' ||
                      !entry.answer ||
                      savingId === entry.request.request_id
                    }
                    onClick={() => beginSave(id)}
                  >
                    В дневник
                  </button>
                )}
                {written && entry.diaryStale && (
                  <button
                    type='button'
                    className='mudrec-diary-btn mudrec-readd-strong'
                    data-testid='mudrec-rewrite-diary'
                    onClick={() => beginSave(id, { force: true })}
                  >
                    Записать исправленную версию
                  </button>
                )}
                {written && !entry.diaryStale && (
                  <button
                    type='button'
                    className='mudrec-readd'
                    data-testid='mudrec-readd-diary'
                    title='Добавить в дневник ещё раз'
                    onClick={() => beginSave(id, { force: true })}
                  >
                    Добавить в дневник ещё раз
                  </button>
                )}
              </span>
            </div>
            {entry.request.synthesis && (
              <p className='mudrec-synth-origin'>
                <span>A · {shortQuote(entry.request.synthesis.a.quote ?? '', 48)}</span>
                {entry.request.synthesis.b?.quote && (
                  <span>B · {shortQuote(entry.request.synthesis.b.quote, 48)}</span>
                )}
                {entry.request.synthesis.topic && (
                  <span>Тема · {entry.request.synthesis.topic}</span>
                )}
              </p>
            )}
            {confirmId === id && (
              <p className='mudrec-confirm' role='alertdialog' aria-label='Удалить карточку'>
                Удалить карточку? Запись в дневнике, если она есть, останется.
                <button type='button' className='mudrec-diary-btn' onClick={() => onDelete?.(id)}>
                  Удалить
                </button>
                <button type='button' className='mudrec-readd' onClick={() => setConfirmId(null)}>
                  Отмена
                </button>
              </p>
            )}
            {editing && (
              <form
                className='mudrec-edit'
                data-mudrec-editing=''
                onSubmit={(event) => {
                  event.preventDefault();
                  onUpdate?.(id, draft);
                  setEditingId(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setEditingId(null);
                  }
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    onUpdate?.(id, draft);
                    setEditingId(null);
                  }
                }}
              >
                <label className='mudrec-hint'>
                  Цитата
                  <textarea
                    className='mudrec-field'
                    aria-label='Цитата'
                    rows={3}
                    value={draft.quote}
                    onChange={(event) => setDraft({ ...draft, quote: event.target.value })}
                  />
                </label>
                <label className='mudrec-hint'>
                  Моя мысль
                  <textarea
                    className='mudrec-field'
                    aria-label='Моя мысль'
                    rows={2}
                    value={draft.thought}
                    onChange={(event) => setDraft({ ...draft, thought: event.target.value })}
                  />
                </label>
                <label className='mudrec-hint'>
                  Ответ
                  <textarea
                    className='mudrec-field'
                    aria-label='Ответ'
                    rows={4}
                    value={draft.answer}
                    onChange={(event) => setDraft({ ...draft, answer: event.target.value })}
                  />
                </label>
                <div className='mudrec-actions'>
                  <button type='submit' className='mudrec-diary-btn'>
                    Сохранить
                  </button>
                  <button type='button' className='mudrec-readd' onClick={() => setEditingId(null)}>
                    Отмена
                  </button>
                </div>
              </form>
            )}
            {!editing && lead && (
              <blockquote
                ref={keepSelectionGesture}
                className='mudrec-quote mudrec-selectable'
                data-mudrec-selectable=''
              >
                {lead.quoted ? `«${lead.text}»` : lead.text}
              </blockquote>
            )}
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
            {showSaveButton && saved?.state === 'error' && saved.message && (
              <p role='alert' className='mudrec-error'>
                {saved.message}
              </p>
            )}
            {!editing && lead?.quoted && entry.request.thought && (
              <p
                ref={keepSelectionGesture}
                className='mudrec-note mudrec-selectable'
                data-mudrec-selectable=''
              >
                Моя мысль: {entry.request.thought}
              </p>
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
            {!editing && entry.answer && (
              <div
                ref={keepSelectionGesture}
                className='mudrec-answer mudrec-selectable'
                data-mudrec-selectable=''
              >
                <SafeMarkdown source={entry.answer} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
};
