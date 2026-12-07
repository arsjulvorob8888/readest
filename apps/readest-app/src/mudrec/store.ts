import { create } from 'zustand';

import { postDiarySave } from './client';
import {
  pullAnswers,
  pullMentorStatus,
  pullDiaryStatus,
  enqueueAndSend,
  retryQueued,
  omitDeleted,
  hasDiaryQueue,
  applyDiaryQueueUpdate,
  entryAfterDiarySave,
} from './queue';
import { DEFAULT_RELAY_URL, DIARY_RATE_LIMIT_RETRY_MS } from './messages';
import { MudrecRelayError } from './relayUrl';
import {
  loadDeletedIds,
  loadEntries,
  loadRelayUrl,
  saveDeletedIds,
  saveEntries,
  saveRelayUrl,
} from './storage';
import type { MudrecEntry, MudrecSelectionInput } from './types';

/** Тик не затирает карточку, которую отправка уже обновила, пока запрос был в пути. */
const mergeTick = (
  started: MudrecEntry[],
  produced: MudrecEntry[],
  latest: MudrecEntry[],
): MudrecEntry[] => {
  const startedIds = new Set(started.map((entry) => entry.request.request_id));
  const producedById = new Map(produced.map((entry) => [entry.request.request_id, entry]));
  return latest.map((entry) => {
    if (!startedIds.has(entry.request.request_id)) return entry;
    const next = producedById.get(entry.request.request_id);
    if (!next) return entry;
    if (next.diaryWrite?.state === 'writing' && entry.diaryWrite?.state !== 'writing') return entry;
    if (next.delivery === 'queued' && entry.delivery === 'sent') return entry;
    if (entry.diaryWrite?.state === 'written' && next.diaryWrite?.state !== 'written') return entry;
    if (entry.answerDiary?.state === 'written' && next.answerDiary?.state !== 'written')
      return entry;
    if (entry.status === 'answered' && entry.answer && next.status === 'pending' && !next.answer) {
      return entry;
    }
    return next;
  });
};

interface MudrecState {
  entries: MudrecEntry[];
  relayUrl: string;
  hydrated: boolean;
  /** Последний опрос GET /answers не удался. Не пишется в историю. */
  relayUnreachable: boolean;
  hydrate: () => void;
  setRelayUrl: (url: string) => { ok: true; url: string } | { ok: false; message: string };
  resetRelayUrl: () => void;
  submit: (input: MudrecSelectionInput) => Promise<{ ok: boolean; message?: string }>;
  /** Кнопка «В дневник» и «Повторить сейчас». force — новая запись. Правка уходит в override. */
  saveToDiary: (requestId: string, options?: { force?: boolean }) => Promise<void>;
  /** GET /status для карточек «В дневник» в очереди. */
  refreshDiaryQueue: () => Promise<void>;
  /** Повтор POST /command после mentor=error. Тот же request_id уходит ещё раз. */
  retryMentor: (requestId: string) => void;
  updateCard: (
    requestId: string,
    fields: { quote: string; thought: string; answer: string },
  ) => void;
  /** Только локально. Дневник на реле не трогает. */
  deleteCard: (requestId: string) => MudrecEntry | null;
  restoreCard: (entry: MudrecEntry) => void;
  tick: () => Promise<void>;
}

const withoutDeleted = (entries: MudrecEntry[]): MudrecEntry[] =>
  omitDeleted(entries, new Set(loadDeletedIds()));

const diarySaveInflight = new Map<string, Promise<void>>();
let diaryStatusInflight: Promise<void> | null = null;
let diaryRetryTimer: ReturnType<typeof setTimeout> | null = null;

const scheduleDiaryRetry = (retry: () => Promise<void>) => {
  if (typeof window === 'undefined' || diaryRetryTimer) return;
  diaryRetryTimer = setTimeout(() => {
    diaryRetryTimer = null;
    void retry();
  }, DIARY_RATE_LIMIT_RETRY_MS);
};

export const useMudrecStore = create<MudrecState>((set, get) => ({
  entries: [],
  relayUrl: DEFAULT_RELAY_URL,
  hydrated: false,
  relayUnreachable: false,
  hydrate: () => {
    if (get().hydrated) return;
    set({ entries: loadEntries(), relayUrl: loadRelayUrl(), hydrated: true });
  },
  setRelayUrl: (url) => {
    try {
      const normalized = saveRelayUrl(url);
      set({ relayUrl: normalized });
      return { ok: true as const, url: normalized };
    } catch (error) {
      const message = error instanceof MudrecRelayError ? error.message : 'Некорректный адрес реле';
      return { ok: false as const, message };
    }
  },
  resetRelayUrl: () => {
    const url = saveRelayUrl(DEFAULT_RELAY_URL);
    set({ relayUrl: url });
  },
  submit: async (input) => {
    const state = get();
    const result = await enqueueAndSend(input, {
      relayUrl: state.relayUrl,
      entries: state.entries,
      onPending: (entries) => set({ entries }),
    });
    let entries = result.entries;
    let relayUnreachable = false;
    if (!result.message) {
      const pulled = await pullAnswers(entries, state.relayUrl);
      entries = pulled.entries;
      relayUnreachable = pulled.relayUnreachable;
    }
    entries = withoutDeleted(entries);
    saveEntries(entries);
    set({ entries, relayUnreachable });
    return { ok: !result.message, message: result.message };
  },
  saveToDiary: (requestId, options) => {
    const pending = diarySaveInflight.get(requestId);
    if (pending) return pending;
    let finish: () => void = () => {};
    const work = new Promise<void>((resolve) => {
      finish = resolve;
    });
    diarySaveInflight.set(requestId, work);
    void (async () => {
      try {
        const current = get().entries.find((entry) => entry.request.request_id === requestId);
        if (!current) return;
        const override = current.edited
          ? {
              quote: current.request.quote,
              thought: current.request.thought,
              ...(current.answer !== undefined ? { answer: current.answer } : {}),
            }
          : undefined;
        const result = await postDiarySave(get().relayUrl, requestId, undefined, {
          force: options?.force,
          override,
        });
        const entries = get().entries.map((entry) =>
          entry.request.request_id === requestId ? entryAfterDiarySave(entry, result) : entry,
        );
        saveEntries(entries);
        set({ entries });
        if (result.retrySoon) scheduleDiaryRetry(() => get().refreshDiaryQueue());
      } finally {
        if (diarySaveInflight.get(requestId) === work) diarySaveInflight.delete(requestId);
        finish();
      }
    })();
    return work;
  },
  updateCard: (requestId, fields) => {
    const entries = get().entries.map((entry) =>
      entry.request.request_id === requestId
        ? {
            ...entry,
            edited: true,
            diaryStale: true,
            answer: fields.answer,
            request: { ...entry.request, quote: fields.quote, thought: fields.thought },
          }
        : entry,
    );
    saveEntries(entries);
    set({ entries });
  },
  deleteCard: (requestId) => {
    const entry = get().entries.find((item) => item.request.request_id === requestId) ?? null;
    if (!entry) return null;
    const ids = loadDeletedIds();
    if (!ids.includes(requestId)) saveDeletedIds([requestId, ...ids]);
    const entries = get().entries.filter((item) => item.request.request_id !== requestId);
    saveEntries(entries);
    set({ entries });
    return entry;
  },
  restoreCard: (entry) => {
    saveDeletedIds(loadDeletedIds().filter((id) => id !== entry.request.request_id));
    const entries = [
      entry,
      ...get().entries.filter((item) => item.request.request_id !== entry.request.request_id),
    ];
    saveEntries(entries);
    set({ entries });
  },
  refreshDiaryQueue: () => {
    if (diaryStatusInflight) return diaryStatusInflight;
    const run = (async () => {
      const started = get().entries;
      if (!hasDiaryQueue(started)) return;
      const refreshed = await pullDiaryStatus(started, get().relayUrl);
      const latest = get().entries;
      const startedById = new Map(started.map((entry) => [entry.request.request_id, entry]));
      const refreshedById = new Map(
        refreshed.entries.map((entry) => [entry.request.request_id, entry]),
      );
      const entries = latest.map((entry) => {
        const before = startedById.get(entry.request.request_id);
        const after = refreshedById.get(entry.request.request_id);
        if (!before || !after || after === before) return entry;
        return applyDiaryQueueUpdate(entry, after);
      });
      if (JSON.stringify(entries) !== JSON.stringify(latest)) {
        saveEntries(entries);
        set({ entries });
      }
      if (refreshed.retrySoon) scheduleDiaryRetry(() => get().refreshDiaryQueue());
    })();
    diaryStatusInflight = run;
    void run.finally(() => {
      if (diaryStatusInflight === run) diaryStatusInflight = null;
    });
    return run;
  },
  retryMentor: (requestId) => {
    const entries = get().entries.map((entry) => {
      if (entry.request.request_id !== requestId || entry.mentor?.state !== 'error') return entry;
      const { postRetryAt: _drop, accepted: _accepted, ...rest } = entry;
      return {
        ...rest,
        status: 'pending' as const,
        delivery: 'queued' as const,
        error: undefined,
        postAttempts: 0,
        mentor: undefined,
      };
    });
    saveEntries(entries);
    set({ entries });
    void get().tick();
  },
  tick: async () => {
    const state = get();
    let entries = await retryQueued(state.entries, state.relayUrl);
    entries = await pullMentorStatus(entries, state.relayUrl);
    const pulled = await pullAnswers(entries, state.relayUrl);
    // Раньше сюда попадало `entries` до pullAnswers, и ответ из /answers терялся.
    entries = pulled.entries;
    entries = withoutDeleted(mergeTick(state.entries, entries, get().entries));
    const entriesChanged = JSON.stringify(entries) !== JSON.stringify(get().entries);
    if (entriesChanged) saveEntries(entries);
    if (entriesChanged || pulled.relayUnreachable !== state.relayUnreachable) {
      set({ entries, relayUnreachable: pulled.relayUnreachable });
    }
  },
}));
