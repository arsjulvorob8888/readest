'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { writeTextToClipboard } from '@/utils/clipboard';
import { eventDispatcher } from '@/utils/event';
import { POLL_INTERVAL_MS } from '../messages';
import type { MudrecBox } from '../placeMenu';
import { heldForBook } from '../quoteHold';
import { readMudrecCardSelection } from '../selection';
import { useDiaryQueuePoll, useDiaryQueueSync, useMudrecSync } from '../useMudrecSync';
import { useMudrecStore } from '../store';
import type { MudrecBookRef, MudrecEntry, MudrecLocation } from '../types';
import MudrecComposer from './MudrecComposer';
import { MudrecEntryList } from './MudrecEntryList';
import { MudrecFullscreen } from './MudrecFullscreen';
import './mudrec.css';

interface CardDraft {
  quote: string;
  book: MudrecBookRef;
  location: MudrecLocation;
  origin: { command: string; quote: string };
  anchor: MudrecBox | null;
  priorPieces?: string[];
}

const MudrecPanel: React.FC<{ bookKey?: string }> = ({ bookKey }) => {
  const entries = useMudrecStore((state) => state.entries);
  const relayUnreachable = useMudrecStore((state) => state.relayUnreachable);
  const hydrate = useMudrecStore((state) => state.hydrate);
  const saveToDiary = useMudrecStore((state) => state.saveToDiary);
  const retryMentor = useMudrecStore((state) => state.retryMentor);
  const updateCard = useMudrecStore((state) => state.updateCard);
  const deleteCard = useMudrecStore((state) => state.deleteCard);
  const restoreCard = useMudrecStore((state) => state.restoreCard);
  const [now, setNow] = useState(() => Date.now());
  const [draft, setDraft] = useState<CardDraft | null>(null);
  const [full, setFull] = useState(false);
  const [fullView, setFullView] = useState<'cards' | 'synthesis'>('cards');
  const [fullVariant, setFullVariant] = useState<'pair' | 'topic'>('pair');
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [undo, setUndo] = useState<MudrecEntry | null>(null);
  useMudrecSync();
  useDiaryQueueSync();
  useDiaryQueuePoll();

  const waiting = entries.some((entry) => entry.delivery === 'sent' && entry.status === 'pending');

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(() => setNow(Date.now()), POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [waiting]);

  useEffect(() => {
    if (!undo) return;
    const id = window.setTimeout(() => setUndo(null), 5000);
    return () => window.clearTimeout(id);
  }, [undo]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault();
        setFull((open) => {
          if (open) return false;
          setFullView('cards');
          setFullVariant('pair');
          setAnchorId(null);
          return true;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('button, textarea, input, select, a, [data-mudrec-editing]')
      ) {
        return;
      }
      const picked = readMudrecCardSelection();
      if (!picked) return;
      const entry = useMudrecStore
        .getState()
        .entries.find((item) => item.request.request_id === picked.requestId);
      if (!entry) return;
      const held = heldForBook(bookKey, entry.request.book);
      const live = window.getSelection();
      let rect: DOMRect | null = null;
      try {
        const range = live && live.rangeCount > 0 ? live.getRangeAt(0) : null;
        rect =
          range && typeof range.getBoundingClientRect === 'function'
            ? range.getBoundingClientRect()
            : null;
      } catch {
        rect = null;
      }
      setDraft({
        quote: picked.text,
        book: entry.request.book,
        location: held?.location ?? entry.request.location,
        origin: { command: entry.request.command, quote: entry.request.quote },
        anchor:
          rect && (rect.width > 0 || rect.height > 0)
            ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
            : null,
        priorPieces: held?.pieces,
      });
    };
    window.addEventListener('pointerup', onPointerUp);
    return () => window.removeEventListener('pointerup', onPointerUp);
  }, []);

  const copyDraft = async () => {
    if (!draft) return;
    const ok = await writeTextToClipboard(draft.quote);
    if (!ok) {
      eventDispatcher.dispatch('toast', {
        type: 'warning',
        message: 'Не удалось скопировать',
        timeout: 2000,
      });
    }
  };

  return (
    <section aria-label='Мудрец' data-testid='mudrec-panel' className='mudrec-panel'>
      <header className='mudrec-head'>
        <h2>Мудрец</h2>
        <span className='mudrec-head-tools'>
          <span>{entries.length > 0 ? 'карточки' : 'пусто'}</span>
          <button
            type='button'
            className='mudrec-icon-btn'
            title='Развернуть (Ctrl+Shift+M)'
            aria-label='Развернуть'
            onClick={() => {
              setFullView('cards');
              setFullVariant('pair');
              setAnchorId(null);
              setFull(true);
            }}
          >
            <svg width='14' height='14' viewBox='0 0 16 16' aria-hidden>
              <path
                d='M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3'
                fill='none'
                stroke='currentColor'
                strokeWidth='1.4'
              />
            </svg>
          </button>
        </span>
      </header>
      {undo && (
        <p className='mudrec-undo' role='status'>
          Карточка удалена. Запись в дневнике осталась.
          <button
            type='button'
            className='mudrec-readd'
            onClick={() => {
              restoreCard(undo);
              setUndo(null);
            }}
          >
            Вернуть
          </button>
        </p>
      )}
      <MudrecEntryList
        entries={entries}
        now={now}
        relayUnreachable={relayUnreachable}
        onSaveDiary={saveToDiary}
        onRetryMentor={retryMentor}
        onUpdate={updateCard}
        onSynthesize={(requestId) => {
          setAnchorId(requestId);
          setFullVariant('pair');
          setFullView('synthesis');
          setFull(true);
        }}
        onSynthesizeTopic={(requestId) => {
          setAnchorId(requestId);
          setFullVariant('topic');
          setFullView('synthesis');
          setFull(true);
        }}
        onDelete={(requestId) => {
          const removed = deleteCard(requestId);
          if (!removed) return;
          setUndo(removed);
          eventDispatcher.dispatch('toast', {
            type: 'info',
            message: 'Карточка удалена. Запись в дневнике, если она есть, осталась.',
            timeout: 5000,
          });
        }}
      />
      {full &&
        createPortal(
          <MudrecFullscreen
            entries={entries}
            initialView={fullView}
            initialAnchorId={anchorId}
            initialVariant={fullVariant}
            onClose={() => setFull(false)}
          />,
          document.body,
        )}
      {draft &&
        createPortal(
          <MudrecComposer
            quote={draft.quote}
            book={draft.book}
            bookKey={bookKey}
            priorPieces={draft.priorPieces}
            location={draft.location}
            origin={draft.origin}
            anchor={draft.anchor}
            source='card'
            onClose={() => setDraft(null)}
            onCopy={copyDraft}
          />,
          document.body,
        )}
    </section>
  );
};

export default MudrecPanel;
