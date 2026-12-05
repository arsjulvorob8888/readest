import { HISTORY_LIMIT, DEFAULT_RELAY_URL } from './messages';
import { normalizeRelayUrl } from './relayUrl';
import type { MudrecEntry, MudrecStatus } from './types';
import { MUDREC_STATUSES } from './types';

const HISTORY_KEY = 'readrok.mudrec.history';
const URL_KEY = 'readrok.mudrec.relayUrl';

const memory = {
  history: null as string | null,
  url: null as string | null,
};

const bucket = (): Storage | null => {
  try {
    if (typeof localStorage === 'undefined') return null;
    const probe = '__readrok_mudrec__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
};

const isStatus = (value: unknown): value is MudrecStatus =>
  typeof value === 'string' && (MUDREC_STATUSES as readonly string[]).includes(value);

const pick = (value: object, key: string): unknown => (value as { [key: string]: unknown })[key];

const sanitizeEntry = (value: unknown): MudrecEntry | null => {
  if (!value || typeof value !== 'object') return null;
  const request = pick(value, 'request');
  if (!request || typeof request !== 'object') return null;
  const book = pick(request, 'book');
  const location = pick(request, 'location');
  const requestId = pick(request, 'request_id');
  const command = pick(request, 'command');
  const quote = pick(request, 'quote');
  const createdAt = pick(request, 'created_at');
  const title = book && typeof book === 'object' ? pick(book, 'title') : undefined;
  const author = book && typeof book === 'object' ? pick(book, 'author') : undefined;
  const cfi = location && typeof location === 'object' ? pick(location, 'cfi') : undefined;
  const chapter = location && typeof location === 'object' ? pick(location, 'chapter') : undefined;
  const page = location && typeof location === 'object' ? pick(location, 'page') : undefined;
  const percent = location && typeof location === 'object' ? pick(location, 'percent') : undefined;
  if (
    typeof requestId !== 'string' ||
    typeof command !== 'string' ||
    typeof quote !== 'string' ||
    typeof createdAt !== 'string' ||
    typeof title !== 'string' ||
    typeof author !== 'string' ||
    typeof cfi !== 'string' ||
    typeof chapter !== 'string'
  ) {
    return null;
  }
  const status = pick(value, 'status');
  const delivery = pick(value, 'delivery');
  if (!isStatus(status)) return null;
  if (delivery !== 'queued' && delivery !== 'sent') return null;
  const thought = pick(request, 'thought');
  const tags = pick(request, 'tags');
  const answer = pick(value, 'answer');
  const error = pick(value, 'error');
  const notice = pick(value, 'notice');
  const sourceRaw = pick(request, 'source');
  const originRaw = pick(request, 'origin');
  const originCommand =
    originRaw && typeof originRaw === 'object' ? pick(originRaw, 'command') : undefined;
  const originQuote =
    originRaw && typeof originRaw === 'object' ? pick(originRaw, 'quote') : undefined;
  const origin =
    typeof originCommand === 'string' && typeof originQuote === 'string'
      ? { command: originCommand, quote: originQuote }
      : undefined;
  const source = sourceRaw === 'mentor-answer' || origin ? ('mentor-answer' as const) : undefined;
  return {
    request: {
      request_id: requestId,
      command,
      quote,
      thought: typeof thought === 'string' ? thought : '',
      tags: Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string') : [],
      book: { title, author },
      location: {
        cfi,
        chapter,
        page: typeof page === 'number' ? page : null,
        percent: typeof percent === 'number' ? percent : null,
      },
      created_at: createdAt,
      ...(source ? { source } : {}),
      ...(origin ? { origin } : {}),
    },
    status,
    delivery,
    answer: typeof answer === 'string' ? answer : undefined,
    error: typeof error === 'string' ? error : undefined,
    notice: typeof notice === 'string' ? notice : undefined,
  };
};

export const loadEntries = (): MudrecEntry[] => {
  const store = bucket();
  const raw = store ? store.getItem(HISTORY_KEY) : memory.history;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const entry = sanitizeEntry(item);
      return entry ? [entry] : [];
    });
  } catch {
    return [];
  }
};

export const saveEntries = (entries: MudrecEntry[]): void => {
  const trimmed = entries.slice(0, HISTORY_LIMIT);
  const raw = JSON.stringify(trimmed);
  const store = bucket();
  if (store) store.setItem(HISTORY_KEY, raw);
  else memory.history = raw;
};

export const loadRelayUrl = (): string => {
  const store = bucket();
  const raw = (store ? store.getItem(URL_KEY) : memory.url) ?? '';
  if (!raw) return DEFAULT_RELAY_URL;
  try {
    return normalizeRelayUrl(raw);
  } catch {
    return DEFAULT_RELAY_URL;
  }
};

export const saveRelayUrl = (url: string): string => {
  const normalized = normalizeRelayUrl(url);
  const store = bucket();
  if (store) store.setItem(URL_KEY, normalized);
  else memory.url = normalized;
  return normalized;
};
