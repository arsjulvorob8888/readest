'use client';

import React, { useEffect } from 'react';

import { useMudrecSync } from '../useMudrecSync';
import { useMudrecStore } from '../store';
import { MudrecEntryList } from './MudrecEntryList';
import './mudrec.css';

const MudrecPanel: React.FC = () => {
  const entries = useMudrecStore((state) => state.entries);
  const hydrate = useMudrecStore((state) => state.hydrate);
  useMudrecSync();

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  return (
    <section aria-label='Мудрец' data-testid='mudrec-panel' className='mudrec-panel'>
      <header className='mudrec-head'>
        <h2>Мудрец</h2>
        <span>{entries.length > 0 ? 'карточки' : 'пусто'}</span>
      </header>
      <MudrecEntryList entries={entries} />
    </section>
  );
};

export default MudrecPanel;
