'use client';

import React, { useEffect, useMemo, useState } from 'react';

import { commandById } from '../commands';
import {
  EMPTY_CARD_QUERY,
  cardLead,
  cardStamp,
  filterCards,
  isDiaryWritten,
  shortQuote,
  stepIndex,
  type CardQuery,
} from '../cardIndex';
import { useMudrecStore } from '../store';
import type { MudrecEntry, MudrecSelectionInput } from '../types';
import { MUDREC_VIEWS } from '../views';
import { MudrecEntryList } from './MudrecEntryList';
import { MudrecSynthesis } from './MudrecSynthesis';

import './mudrec.css';

const FOLLOWUP_ID = 'explain_simple';

export const MudrecFullscreen: React.FC<{
  entries: MudrecEntry[];
  initialId?: string | null;
  initialView?: string;
  initialAnchorId?: string | null;
  initialVariant?: 'pair' | 'topic';
  onClose: () => void;
  onSubmit?: (input: MudrecSelectionInput) => Promise<{ ok: boolean; message?: string }>;
}> = ({
  entries,
  initialId,
  initialView,
  initialAnchorId,
  initialVariant = 'pair',
  onClose,
  onSubmit,
}) => {
  const saveToDiary = useMudrecStore((state) => state.saveToDiary);
  const retryMentor = useMudrecStore((state) => state.retryMentor);
  const updateCard = useMudrecStore((state) => state.updateCard);
  const deleteCard = useMudrecStore((state) => state.deleteCard);
  const submit = useMudrecStore((state) => state.submit);
  const send = onSubmit ?? submit;
  const [view, setView] = useState(initialView === 'synthesis' ? 'synthesis' : 'cards');
  const [anchorId, setAnchorId] = useState<string | null>(initialAnchorId ?? null);
  const [variant, setVariant] = useState<'pair' | 'topic'>(initialVariant);
  const [query, setQuery] = useState<CardQuery>(EMPTY_CARD_QUERY);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialId ?? entries[0]?.request.request_id ?? null,
  );
  const [question, setQuestion] = useState('');
  const visible = useMemo(() => filterCards(entries, query), [entries, query]);
  const selected =
    visible.find((entry) => entry.request.request_id === selectedId) ?? visible[0] ?? null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (event.key === 'Escape' && !typing) {
        event.preventDefault();
        onClose();
        return;
      }
      if (typing || visible.length === 0) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = visible.findIndex(
          (entry) => entry.request.request_id === selected?.request.request_id,
        );
        const next = stepIndex(
          index < 0 ? 0 : index,
          event.key === 'ArrowDown' ? 1 : -1,
          visible.length,
        );
        setSelectedId(visible[next]?.request.request_id ?? null);
      }
      if (event.key === 'Enter' && selected) {
        document.getElementById('mudrec-full-detail')?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, selected, visible]);

  const books = [...new Set(entries.map((entry) => entry.request.book.title).filter(Boolean))];
  const commands = [...new Set(entries.map((entry) => entry.request.command))];

  const ask = async () => {
    const text = question.trim();
    if (!text || !selected) return;
    const command = commandById(FOLLOWUP_ID);
    if (!command) return;
    setQuestion('');
    await send({
      command: command.id,
      quote: selected.request.quote,
      thought: text,
      tags: [],
      book: selected.request.book,
      location: selected.request.location,
      origin: { command: selected.request.command, quote: selected.request.quote },
    });
  };

  return (
    <div className='mudrec-full' role='dialog' aria-label='Мудрец на весь экран'>
      <header className='mudrec-full-head'>
        <h2>Мудрец</h2>
        <div className='mudrec-views' role='tablist' aria-label='Виды'>
          {MUDREC_VIEWS.map((item) => (
            <button
              key={item.id}
              type='button'
              role='tab'
              aria-selected={item.id === view}
              className='mudrec-view'
              disabled={!item.ready}
              title={item.ready ? item.label : 'Скоро'}
              onClick={() => {
                if (item.ready) setView(item.id);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <button
          type='button'
          className='mudrec-icon-btn'
          title='Свернуть (Ctrl+Shift+M)'
          aria-label='Свернуть'
          onClick={onClose}
        >
          Свернуть
        </button>
      </header>
      {view === 'synthesis' ? (
        <MudrecSynthesis
          key={`${variant}:${anchorId ?? 'daily'}`}
          entries={entries}
          initialAnchorId={anchorId}
          initialVariant={variant}
          onSubmit={send}
        />
      ) : (
        <div className='mudrec-full-body'>
          <aside className='mudrec-full-list'>
            <input
              className='mudrec-field'
              placeholder='Поиск по цитате, мысли, ответу'
              aria-label='Поиск'
              value={query.text}
              onChange={(event) => setQuery({ ...query, text: event.target.value })}
            />
            <div className='mudrec-filters'>
              <select
                aria-label='Книга'
                value={query.book}
                onChange={(event) => setQuery({ ...query, book: event.target.value })}
              >
                <option value=''>Все книги</option>
                {books.map((book) => (
                  <option key={book} value={book}>
                    {book}
                  </option>
                ))}
              </select>
              <select
                aria-label='Команда'
                value={query.command}
                onChange={(event) => setQuery({ ...query, command: event.target.value })}
              >
                <option value=''>Все команды</option>
                {commands.map((command) => (
                  <option key={command} value={command}>
                    {command}
                  </option>
                ))}
              </select>
              <select
                aria-label='Дневник'
                value={query.diary}
                onChange={(event) =>
                  setQuery({ ...query, diary: event.target.value as CardQuery['diary'] })
                }
              >
                <option value='all'>Дневник: все</option>
                <option value='written'>Записано</option>
                <option value='unwritten'>Не записано</option>
              </select>
              <select
                aria-label='Порядок'
                value={query.sort}
                onChange={(event) =>
                  setQuery({ ...query, sort: event.target.value as CardQuery['sort'] })
                }
              >
                <option value='newest'>Сначала новые</option>
                <option value='oldest'>Сначала старые</option>
              </select>
            </div>
            <ul className='mudrec-compact'>
              {visible.map((entry) => (
                <li key={entry.request.request_id}>
                  <button
                    type='button'
                    className='mudrec-compact-btn'
                    data-active={entry.request.request_id === selected?.request.request_id}
                    onClick={() => setSelectedId(entry.request.request_id)}
                  >
                    <span className='mudrec-compact-title'>{entry.request.command}</span>
                    <span>{entry.request.book.title || 'Без названия'}</span>
                    <span>{cardStamp(entry.request.created_at)}</span>
                    <span>
                      {shortQuote(cardLead(entry.request.quote, entry.request.thought)?.text ?? '')}
                    </span>
                    <span className='mudrec-badge'>
                      {isDiaryWritten(entry) ? 'записано' : 'не записано'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <section id='mudrec-full-detail' className='mudrec-full-detail' tabIndex={-1}>
            {selected ? (
              <>
                <div className='mudrec-reading'>
                  <MudrecEntryList
                    entries={[selected]}
                    onSaveDiary={saveToDiary}
                    onRetryMentor={retryMentor}
                    onUpdate={updateCard}
                    onDelete={(requestId) => {
                      deleteCard(requestId);
                    }}
                    onSynthesize={(requestId) => {
                      setAnchorId(requestId);
                      setVariant('pair');
                      setView('synthesis');
                    }}
                    onSynthesizeTopic={(requestId) => {
                      setAnchorId(requestId);
                      setVariant('topic');
                      setView('synthesis');
                    }}
                  />
                </div>
                <form
                  className='mudrec-follow'
                  onSubmit={(event) => {
                    event.preventDefault();
                    void ask();
                  }}
                >
                  <label className='mudrec-hint'>
                    Вопрос по этой карточке
                    <textarea
                      className='mudrec-field'
                      aria-label='Вопрос по этой карточке'
                      rows={2}
                      placeholder='Спросить простыми словами, цитата карточки приложится'
                      value={question}
                      onChange={(event) => setQuestion(event.target.value)}
                    />
                  </label>
                  <button type='submit' className='mudrec-diary-btn' disabled={!question.trim()}>
                    Спросить
                  </button>
                </form>
              </>
            ) : (
              <p className='mudrec-hint'>Нет карточек по этому фильтру.</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
