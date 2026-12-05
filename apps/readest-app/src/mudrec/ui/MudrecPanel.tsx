'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { writeTextToClipboard } from '@/utils/clipboard';
import { eventDispatcher } from '@/utils/event';
import { POLL_INTERVAL_MS } from '../messages';
import { readMudrecCardSelection } from '../selection';
import { useMudrecSync } from '../useMudrecSync';
import { useMudrecStore } from '../store';
import type { MudrecBookRef, MudrecLocation } from '../types';
import MudrecComposer from './MudrecComposer';
import { MudrecEntryList } from './MudrecEntryList';
import './mudrec.css';

interface CardDraft {
  quote: string;
  book: MudrecBookRef;
  location: MudrecLocation;
  origin: { command: string; quote: string };
}

const MudrecPanel: React.FC = () => {
  const entries = useMudrecStore((state) => state.entries);
  const relayUnreachable = useMudrecStore((state) => state.relayUnreachable);
  const hydrate = useMudrecStore((state) => state.hydrate);
  const [now, setNow] = useState(() => Date.now());
  const [draft, setDraft] = useState<CardDraft | null>(null);
  useMudrecSync();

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
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const picked = readMudrecCardSelection();
      if (!picked) return;
      const entry = useMudrecStore
        .getState()
        .entries.find((item) => item.request.request_id === picked.requestId);
      if (!entry) return;
      setDraft({
        quote: picked.text,
        book: entry.request.book,
        location: entry.request.location,
        origin: { command: entry.request.command, quote: entry.request.quote },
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
        <span>{entries.length > 0 ? 'карточки' : 'пусто'}</span>
      </header>
      <MudrecEntryList entries={entries} now={now} relayUnreachable={relayUnreachable} />
      {draft &&
        createPortal(
          <MudrecComposer
            quote={draft.quote}
            book={draft.book}
            location={draft.location}
            origin={draft.origin}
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
