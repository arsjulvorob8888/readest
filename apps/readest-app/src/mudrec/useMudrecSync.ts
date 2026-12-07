import { useEffect } from 'react';

import { DIARY_QUEUE_POLL_MS, POLL_INTERVAL_MS } from './messages';
import { hasDiaryQueue, hasMudrecWork } from './queue';
import { useMudrecStore } from './store';

let users = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let diaryUsers = 0;
let diaryTimer: ReturnType<typeof setInterval> | null = null;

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

/** GET /status для очереди дневника: сразу при старте читалки и дальше раз в 10–15 секунд. */
export const useDiaryQueueSync = () => {
  const queued = useMudrecStore((state) => hasDiaryQueue(state.entries));

  useEffect(() => {
    if (!queued || typeof window === 'undefined') return;
    diaryUsers += 1;
    if (diaryUsers === 1) {
      void useMudrecStore.getState().refreshDiaryQueue();
      diaryTimer = setInterval(() => {
        void useMudrecStore.getState().refreshDiaryQueue();
      }, DIARY_QUEUE_POLL_MS);
    }
    return () => {
      diaryUsers -= 1;
      if (diaryUsers === 0 && diaryTimer) {
        clearInterval(diaryTimer);
        diaryTimer = null;
      }
    };
  }, [queued]);
};

/** Ещё одна проверка в момент открытия панели, даже если опрос уже идёт. */
export const useDiaryQueuePoll = () => {
  const queued = useMudrecStore((state) => hasDiaryQueue(state.entries));

  useEffect(() => {
    if (!queued || typeof window === 'undefined') return;
    void useMudrecStore.getState().refreshDiaryQueue();
  }, [queued]);
};
