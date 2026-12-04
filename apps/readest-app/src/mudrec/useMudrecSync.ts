import { useEffect } from 'react';

import { POLL_INTERVAL_MS } from './messages';
import { hasMudrecWork } from './queue';
import { useMudrecStore } from './store';

let users = 0;
let timer: ReturnType<typeof setInterval> | null = null;

/** Опрос ответов и повтор очереди, пока есть незакрытые запросы. Один таймер на приложение. */
export const useMudrecSync = () => {
  const hasWork = useMudrecStore((state) => hasMudrecWork(state.entries));
  const hydrate = useMudrecStore((state) => state.hydrate);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (!hasWork || typeof window === 'undefined') return;
    users += 1;
    if (users === 1) {
      void useMudrecStore.getState().tick();
      timer = setInterval(() => {
        void useMudrecStore.getState().tick();
      }, POLL_INTERVAL_MS);
    }
    return () => {
      users -= 1;
      if (users === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, [hasWork]);
};
