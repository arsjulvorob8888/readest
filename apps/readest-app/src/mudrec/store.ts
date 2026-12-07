import { create } from 'zustand';

import { postDiarySave } from './client';
import { pullAnswers, pullMentorStatus, enqueueAndSend, retryQueued, omitDeleted } from './queue';
import { DEFAULT_RELAY_URL } from './messages';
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
  /** Кнопка «В дневник». force — новая запись. Правка уходит в override. */
  saveToDiary: (requestId: string, options?: { force?: boolean }) => Promise<void>;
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
  saveToDiary: async (requestId, options) => {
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
    const wrote = result.state === 'written' || result.state === 'queued';
    const entries = get().entries.map((entry) =>
      entry.request.request_id === requestId
        ? {
            ...entry,
            ...(wrote ? { diaryStale: false } : {}),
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
  tick: async () => {
    const state = get();
    let entries = await retryQueued(state.entries, state.relayUrl);
    entries = await pullMentorStatus(entries, state.relayUrl);
    const pulled = await pullAnswers(entries, state.relayUrl);
    entries = withoutDeleted(mergeTick(state.entries, entries, get().entries));
    const entriesChanged = JSON.stringify(entries) !== JSON.stringify(get().entries);
    if (entriesChanged) saveEntries(entries);
    if (entriesChanged || pulled.relayUnreachable !== state.relayUnreachable) {
      set({ entries, relayUnreachable: pulled.relayUnreachable });
    }
  },
}));
