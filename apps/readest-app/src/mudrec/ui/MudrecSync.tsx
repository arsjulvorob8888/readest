'use client';

import React, { useEffect, useSyncExternalStore } from 'react';

import {
  clearHeldQuote,
  forgetQuoteIfOtherBook,
  getHeldQuote,
  subscribeHeldQuote,
} from '../quoteHold';
import { useDiaryQueueSync, useMudrecSync } from '../useMudrecSync';

import './mudrec.css';

/** Держит опрос реле и плашку «начало цитаты сохранено», пока открыта книга. */
const MudrecSync: React.FC<{ bookKey?: string }> = ({ bookKey }) => {
  useMudrecSync();
  useDiaryQueueSync();
  const held = useSyncExternalStore(subscribeHeldQuote, getHeldQuote, () => null);
  useEffect(() => {
    if (bookKey) forgetQuoteIfOtherBook(bookKey);
  }, [bookKey]);
  if (!held) return null;
  if (bookKey && held.bookKey && held.bookKey !== bookKey) return null;
  return (
    <div className='mudrec-held' role='status'>
      <span>Начало цитаты сохранено — перелистни и выдели продолжение</span>
      <button type='button' className='mudrec-held-cancel' onClick={clearHeldQuote}>
        Отмена
      </button>
    </div>
  );
};

export default MudrecSync;
