import { create } from 'zustand';

import { pullAnswers, enqueueAndSend, retryQueued } from './queue';
import { DEFAULT_RELAY_URL } from './messages';
import { MudrecRelayError } from './relayUrl';
import { loadEntries, loadRelayUrl, saveEntries, saveRelayUrl } from './storage';
import type { MudrecEntry, MudrecSelectionInput } from './types';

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
    });
    let entries = result.entries;
    let relayUnreachable = state.relayUnreachable;
    if (!result.message) {
      const pulled = await pullAnswers(entries, state.relayUrl);
      entries = pulled.entries;
      relayUnreachable = pulled.relayUnreachable;
    }
    saveEntries(entries);
    set({ entries, relayUnreachable });
    return { ok: !result.message, message: result.message };
  },
  tick: async () => {
    const state = get();
    let entries = await retryQueued(state.entries, state.relayUrl);
    const pulled = await pullAnswers(entries, state.relayUrl);
    entries = pulled.entries;
    const entriesChanged = JSON.stringify(entries) !== JSON.stringify(state.entries);
    if (entriesChanged) saveEntries(entries);
    if (entriesChanged || pulled.relayUnreachable !== state.relayUnreachable) {
      set({ entries, relayUnreachable: pulled.relayUnreachable });
    }
  },
}));
