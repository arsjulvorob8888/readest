import { fetchAnswers, postCommand, type RelayFetch } from './client';
import { HISTORY_LIMIT, RELAY_DOWN_MESSAGE } from './messages';
import { MudrecRelayError } from './relayUrl';
import { buildRequest } from './payload';
import type { MudrecAnswer, MudrecEntry, MudrecSelectionInput } from './types';

const cap = (entries: MudrecEntry[]): MudrecEntry[] => entries.slice(0, HISTORY_LIMIT);

export const pendingSince = (entries: MudrecEntry[]): string | null => {
  const stamps = entries
    .filter((entry) => entry.delivery === 'sent' && entry.status === 'pending')
    .map((entry) => entry.request.created_at)
    .sort();
  return stamps[0] ?? null;
};

export const hasMudrecWork = (entries: MudrecEntry[]): boolean =>
  entries.some(
    (entry) =>
      entry.delivery === 'queued' || (entry.delivery === 'sent' && entry.status === 'pending'),
  );

export const applyAnswers = (entries: MudrecEntry[], answers: MudrecAnswer[]): MudrecEntry[] => {
  const byId = new Map(answers.map((answer) => [answer.request_id, answer]));
  return entries.map((entry) => {
    const answer = byId.get(entry.request.request_id);
    if (!answer || answer.status === 'pending') return entry;
    return {
      ...entry,
      status: answer.status,
      answer: answer.answer,
      error: answer.status === 'error' ? answer.error || 'Ошибка реле' : undefined,
      notice: undefined,
      delivery: 'sent' as const,
    };
  });
};

export interface SendResult {
  entries: MudrecEntry[];
  message?: string;
}

export const enqueueAndSend = async (
  input: MudrecSelectionInput,
  options: {
    relayUrl: string;
    entries: MudrecEntry[];
    fetchImpl?: RelayFetch;
    now?: () => Date;
    requestId?: () => string;
  },
): Promise<SendResult> => {
  const request = buildRequest(input, { now: options.now, requestId: options.requestId });
  const base: MudrecEntry = { request, status: 'pending', delivery: 'queued' };
  try {
    await postCommand(options.relayUrl, request, options.fetchImpl);
    return { entries: cap([{ ...base, delivery: 'sent' }, ...options.entries]) };
  } catch (error) {
    if (error instanceof MudrecRelayError && !error.retryable) {
      return {
        entries: cap([
          {
            ...base,
            delivery: 'sent',
            status: 'error',
            error: error.message,
          },
          ...options.entries,
        ]),
        message: error.message,
      };
    }
    const message = error instanceof Error ? error.message : RELAY_DOWN_MESSAGE;
    return {
      entries: cap([{ ...base, notice: message }, ...options.entries]),
      message,
    };
  }
};

export const retryQueued = async (
  entries: MudrecEntry[],
  relayUrl: string,
  fetchImpl?: RelayFetch,
): Promise<MudrecEntry[]> => {
  const next: MudrecEntry[] = [];
  for (const entry of entries) {
    if (entry.delivery !== 'queued') {
      next.push(entry);
      continue;
    }
    try {
      await postCommand(relayUrl, entry.request, fetchImpl);
      next.push({ ...entry, delivery: 'sent', notice: undefined });
    } catch (error) {
      if (error instanceof MudrecRelayError && !error.retryable) {
        next.push({
          ...entry,
          delivery: 'sent',
          status: 'error',
          error: error.message,
          notice: undefined,
        });
      } else {
        next.push({
          ...entry,
          notice: error instanceof Error ? error.message : RELAY_DOWN_MESSAGE,
        });
      }
    }
  }
  return next;
};

export interface PullAnswersResult {
  entries: MudrecEntry[];
  relayUnreachable: boolean;
}

export const pullAnswers = async (
  entries: MudrecEntry[],
  relayUrl: string,
  fetchImpl?: RelayFetch,
): Promise<PullAnswersResult> => {
  const since = pendingSince(entries);
  if (!since) return { entries, relayUnreachable: false };
  try {
    const answers = await fetchAnswers(relayUrl, since, fetchImpl);
    return { entries: applyAnswers(entries, answers), relayUnreachable: false };
  } catch {
    return { entries, relayUnreachable: true };
  }
};
