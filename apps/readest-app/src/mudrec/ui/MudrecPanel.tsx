'use client';

import React, { useEffect, useState } from 'react';

import { POLL_INTERVAL_MS } from '../messages';
import { useMudrecSync } from '../useMudrecSync';
import { useMudrecStore } from '../store';
import { MudrecEntryList } from './MudrecEntryList';
import './mudrec.css';

const MudrecPanel: React.FC = () => {
  const entries = useMudrecStore((state) => state.entries);
  const relayUnreachable = useMudrecStore((state) => state.relayUnreachable);
  const hydrate = useMudrecStore((state) => state.hydrate);
  const [now, setNow] = useState(() => Date.now());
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

  return (
    <section aria-label='Мудрец' data-testid='mudrec-panel' className='mudrec-panel'>
      <header className='mudrec-head'>
        <h2>Мудрец</h2>
        <span>{entries.length > 0 ? 'карточки' : 'пусто'}</span>
      </header>
      <MudrecEntryList entries={entries} now={now} relayUnreachable={relayUnreachable} />
    </section>
  );
};

export default MudrecPanel;
