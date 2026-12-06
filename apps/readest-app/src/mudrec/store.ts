import { create } from 'zustand';

import { postDiarySave } from './client';
import { pullAnswers, pullMentorStatus, enqueueAndSend, retryQueued } from './queue';
import { DEFAULT_RELAY_URL } from './messages';
import { MudrecRelayError } from './relayUrl';
import { loadEntries, loadRelayUrl, saveEntries, saveRelayUrl } from './storage';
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
  /** Кнопка «В дневник» на карточке ответа. Команду «В дневник» не трогает. */
  saveToDiary: (requestId: string) => Promise<void>;
  tick: () => Promise<void>;
}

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
    saveEntries(entries);
    set({ entries, relayUnreachable });
    return { ok: !result.message, message: result.message };
  },
  saveToDiary: async (requestId) => {
    const current = get().entries.find((entry) => entry.request.request_id === requestId);
    if (!current || current.request.command === 'В дневник') return;
    const result = await postDiarySave(get().relayUrl, requestId);
    const entries = get().entries.map((entry) =>
      entry.request.request_id === requestId
        ? {
            ...entry,
            answerDiary: {
              state: result.state,
              ...(result.message ? { message: result.message } : {}),
            },
          }
        : entry,
    );
    saveEntries(entries);
    set({ entries });
  },
  tick: async () => {
    const state = get();
    let entries = await retryQueued(state.entries, state.relayUrl);
    entries = await pullMentorStatus(entries, state.relayUrl);
    const pulled = await pullAnswers(entries, state.relayUrl);
    entries = mergeTick(state.entries, entries, get().entries);
    const entriesChanged = JSON.stringify(entries) !== JSON.stringify(get().entries);
    if (entriesChanged) saveEntries(entries);
    if (entriesChanged || pulled.relayUnreachable !== state.relayUnreachable) {
      set({ entries, relayUnreachable: pulled.relayUnreachable });
    }
  },
}));
