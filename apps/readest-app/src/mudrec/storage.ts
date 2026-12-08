import { HISTORY_LIMIT, DEFAULT_RELAY_URL } from './messages';
import { normalizeRelayUrl } from './relayUrl';
import type {
  AnswerDiary,
  DiaryWrite,
  DiaryWriteState,
  MentorState,
  MentorTrack,
  MudrecContext,
  MudrecEntry,
  MudrecImage,
  MudrecStatus,
  SynthesisMode,
  SynthesisSideWire,
  SynthesisWire,
} from './types';
import { MUDREC_STATUSES } from './types';

const STORED_IMAGES = 5;

const HISTORY_KEY = 'readrok.mudrec.history';
const URL_KEY = 'readrok.mudrec.relayUrl';
const DELETED_KEY = 'readrok.mudrec.deleted';
const COUNTS_KEY = 'readrok.mudrec.synthesisCounts';
const TOPICS_KEY = 'readrok.mudrec.topics';
const TOPIC_MEMORY = 10;

const memory = {
  history: null as string | null,
  url: null as string | null,
  deleted: null as string | null,
  counts: null as string | null,
  topics: null as string | null,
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

const DIARY_STATES: readonly DiaryWriteState[] = [
  'writing',
  'written',
  'queued',
  'error',
  'unreachable',
];

const MENTOR_STATES: readonly MentorState[] = [
  'sent',
  'queued_offline',
  'auth_error',
  'answered',
  'relay_down',
  'error',
];

const pick = (value: object, key: string): unknown => (value as { [key: string]: unknown })[key];

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

const diaryFromStored = (value: unknown): DiaryWrite | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const state = pick(value, 'state');
  if (typeof state !== 'string' || !(DIARY_STATES as readonly string[]).includes(state)) {
    return undefined;
  }
  if (state === 'writing') return undefined;
  const detail = textOf(pick(value, 'detail'));
  const path = textOf(pick(value, 'path'));
  return {
    state: state as DiaryWriteState,
    ...(detail ? { detail } : {}),
    ...(path ? { path } : {}),
  };
};

const ANSWER_DIARY_STATES = ['written', 'queued', 'error'] as const;

const answerDiaryFromStored = (value: unknown): AnswerDiary | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const state = pick(value, 'state');
  if (typeof state !== 'string' || !(ANSWER_DIARY_STATES as readonly string[]).includes(state)) {
    return undefined;
  }
  const message = textOf(pick(value, 'message'));
  return {
    state: state as AnswerDiary['state'],
    ...(message ? { message } : {}),
  };
};

const mentorFromStored = (value: unknown): MentorTrack | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const state = pick(value, 'state');
  if (typeof state !== 'string' || !(MENTOR_STATES as readonly string[]).includes(state)) {
    return undefined;
  }
  const nextRetryAt = textOf(pick(value, 'nextRetryAt'));
  const message = textOf(pick(value, 'message'));
  const sentAt = textOf(pick(value, 'sentAt'));
  const checkedAt = pick(value, 'checkedAt');
  const relayDown = pick(value, 'relayDown') === true;
  return {
    state: state as MentorState,
    ...(nextRetryAt ? { nextRetryAt } : {}),
    ...(message ? { message } : {}),
    ...(sentAt ? { sentAt } : {}),
    ...(typeof checkedAt === 'number' && Number.isFinite(checkedAt) ? { checkedAt } : {}),
    ...(relayDown ? { relayDown } : {}),
  };
};

const postTrackFromStored = (
  value: object,
): Pick<MudrecEntry, 'accepted' | 'postAttempts' | 'postRetryAt'> => {
  const attempts = pick(value, 'postAttempts');
  const retryAt = pick(value, 'postRetryAt');
  return {
    ...(pick(value, 'accepted') === true ? { accepted: true as const } : {}),
    ...(typeof attempts === 'number' && Number.isFinite(attempts) && attempts > 0
      ? { postAttempts: Math.floor(attempts) }
      : {}),
    ...(typeof retryAt === 'number' && Number.isFinite(retryAt) ? { postRetryAt: retryAt } : {}),
  };
};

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
  const diaryWrite = diaryFromStored(pick(value, 'diaryWrite'));
  const answerDiary = answerDiaryFromStored(pick(value, 'answerDiary'));
  const mentor = mentorFromStored(pick(value, 'mentor'));
  const commandIsDiary = command === 'В дневник';
  const statusForCard =
    !commandIsDiary &&
    status === 'diary' &&
    answerDiary?.state !== 'written' &&
    answerDiary?.state !== 'queued'
      ? 'answered'
      : status;
  const context = pick(request, 'context');
  const image = imageFrom(pick(request, 'image'));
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
  const synthesis = synthesisFromStored(pick(request, 'synthesis'));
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
      ...(context && typeof context === 'object' ? { context: context as MudrecContext } : {}),
      ...(image ? { image } : {}),
      ...(source ? { source } : {}),
      ...(origin ? { origin } : {}),
      ...(synthesis ? { synthesis } : {}),
    },
    status: statusForCard,
    delivery,
    answer: typeof answer === 'string' ? answer : undefined,
    error: typeof error === 'string' ? error : undefined,
    notice: typeof notice === 'string' ? notice : undefined,
    ...(diaryWrite ? { diaryWrite } : {}),
    ...(answerDiary ? { answerDiary } : {}),
    ...(mentor ? { mentor } : {}),
    ...(pick(value, 'edited') === true ? { edited: true } : {}),
    ...(pick(value, 'diaryStale') === true ? { diaryStale: true } : {}),
    ...(pick(value, 'diaryOmitsBook') === true ? { diaryOmitsBook: true } : {}),
    ...postTrackFromStored(value),
  };
};

const SYNTHESIS_MODES: readonly SynthesisMode[] = ['continue', 'near', 'far', 'opposite'];

const clipStored = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().slice(0, max) : undefined;

const sideFromStored = (value: unknown): SynthesisSideWire | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const requestId = pick(value, 'request_id');
  if (typeof requestId !== 'string' || requestId.length === 0) return undefined;
  const side: SynthesisSideWire = { request_id: requestId };
  const quote = clipStored(pick(value, 'quote'), 4000);
  const thought = clipStored(pick(value, 'thought'), 4000);
  const answer = clipStored(pick(value, 'answer'), 2000);
  if (quote) side.quote = quote;
  if (thought) side.thought = thought;
  if (answer) side.answer = answer;
  const bookRaw = pick(value, 'book');
  if (bookRaw && typeof bookRaw === 'object') {
    const title = clipStored(pick(bookRaw, 'title'), 4000);
    const author = clipStored(pick(bookRaw, 'author'), 4000);
    if (title || author) {
      side.book = { ...(title ? { title } : {}), ...(author ? { author } : {}) };
    }
  }
  const locationRaw = pick(value, 'location');
  if (locationRaw && typeof locationRaw === 'object') {
    const cfi = clipStored(pick(locationRaw, 'cfi'), 4000);
    const chapter = clipStored(pick(locationRaw, 'chapter'), 4000);
    const pageRaw = pick(locationRaw, 'page');
    const percentRaw = pick(locationRaw, 'percent');
    const page =
      typeof pageRaw === 'number' && Number.isFinite(pageRaw)
        ? pageRaw
        : typeof pageRaw === 'string' && pageRaw.trim()
          ? pageRaw.trim().slice(0, 32)
          : undefined;
    const percent =
      typeof percentRaw === 'number' && Number.isFinite(percentRaw)
        ? percentRaw
        : typeof percentRaw === 'string' && percentRaw.trim()
          ? percentRaw.trim().slice(0, 32)
          : undefined;
    if (cfi || chapter || page !== undefined || percent !== undefined) {
      side.location = {
        ...(cfi ? { cfi } : {}),
        ...(chapter ? { chapter } : {}),
        ...(page !== undefined ? { page } : {}),
        ...(percent !== undefined ? { percent } : {}),
      };
    }
  }
  return side;
};

const synthesisFromStored = (value: unknown): SynthesisWire | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const mode = pick(value, 'mode');
  if (typeof mode !== 'string' || !(SYNTHESIS_MODES as readonly string[]).includes(mode)) {
    return undefined;
  }
  const a = sideFromStored(pick(value, 'a'));
  if (!a) return undefined;
  const bRaw = pick(value, 'b');
  const b = bRaw === null ? null : sideFromStored(bRaw);
  const own = clipStored(pick(value, 'own'), 8000);
  const topic = clipStored(pick(value, 'topic'), 200);
  return {
    mode: mode as SynthesisMode,
    a,
    ...(bRaw === null ? { b: null } : {}),
    ...(b ? { b } : {}),
    ...(own ? { own } : {}),
    ...(topic ? { topic } : {}),
  };
};

const readCounts = (): Record<string, number> => {
  const store = bucket();
  const raw = store ? store.getItem(COUNTS_KEY) : memory.counts;
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const counts: Record<string, number> = {};
    for (const [id, count] of Object.entries(parsed)) {
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
        counts[id] = Math.floor(count);
      }
    }
    return counts;
  } catch {
    return {};
  }
};

const writeCounts = (counts: Record<string, number>): void => {
  const store = bucket();
  const raw = JSON.stringify(counts);
  if (store) store.setItem(COUNTS_KEY, raw);
  else memory.counts = raw;
};

/** Сколько раз карточка уже была стороной синтеза. Только локально. */
export const loadSynthesisCounts = (): Record<string, number> => readCounts();

/** Последние темы «Синтеза с темой», новые сверху, не больше десяти. */
export const loadRecentTopics = (): string[] => {
  const store = bucket();
  const raw = store ? store.getItem(TOPICS_KEY) : memory.topics;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim().slice(0, 200))
      .slice(0, TOPIC_MEMORY);
  } catch {
    return [];
  }
};

export const rememberTopic = (topic: string): string[] => {
  const clean = topic.trim().slice(0, 200);
  if (!clean) return loadRecentTopics();
  const next = [clean, ...loadRecentTopics().filter((item) => item !== clean)].slice(
    0,
    TOPIC_MEMORY,
  );
  const store = bucket();
  const raw = JSON.stringify(next);
  if (store) store.setItem(TOPICS_KEY, raw);
  else memory.topics = raw;
  return next;
};

export const bumpSynthesisCounts = (ids: string[]): void => {
  const counts = readCounts();
  for (const id of ids) {
    if (!id) continue;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  writeCounts(counts);
};

export const loadDeletedIds = (): string[] => {
  const store = bucket();
  const raw = store ? store.getItem(DELETED_KEY) : memory.deleted;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => typeof item === 'string' && item.length > 0);
  } catch {
    return [];
  }
};

export const saveDeletedIds = (ids: string[]): void => {
  const unique = [...new Set(ids)];
  const store = bucket();
  const raw = JSON.stringify(unique);
  if (store) store.setItem(DELETED_KEY, raw);
  else memory.deleted = raw;
};

export const isDeletedId = (id: string): boolean => loadDeletedIds().includes(id);

export const loadEntries = (): MudrecEntry[] => {
  const store = bucket();
  const raw = store ? store.getItem(HISTORY_KEY) : memory.history;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const deleted = new Set(loadDeletedIds());
    return parsed.flatMap((item) => {
      const entry = sanitizeEntry(item);
      if (!entry || deleted.has(entry.request.request_id)) return [];
      return [entry];
    });
  } catch {
    return [];
  }
};

const imageFrom = (value: unknown): MudrecImage | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const mime = pick(value, 'mime');
  const data = pick(value, 'data');
  const width = pick(value, 'width');
  const height = pick(value, 'height');
  const kind = pick(value, 'kind');
  const alt = pick(value, 'alt');
  const thumb = pick(value, 'thumb');
  if (mime !== 'image/jpeg' || typeof data !== 'string' || !data) return undefined;
  if (kind !== 'page' && kind !== 'figure' && kind !== 'region') return undefined;
  if (typeof width !== 'number' || typeof height !== 'number') return undefined;
  return {
    mime,
    data,
    width,
    height,
    kind,
    ...(typeof alt === 'string' && alt ? { alt } : {}),
    ...(typeof thumb === 'string' && thumb ? { thumb } : {}),
  };
};

/** В очереди картинка нужна целиком. Уже отправленные храним только свежие. */
export const entriesForStorage = (entries: MudrecEntry[]): MudrecEntry[] => {
  let kept = 0;
  return entries.slice(0, HISTORY_LIMIT).map((entry) => {
    if (!entry.request.image?.data) return entry;
    if (entry.delivery === 'queued') return entry;
    if (kept < STORED_IMAGES) {
      kept += 1;
      const thumb = entry.request.image.thumb;
      if (!thumb) return entry;
      return {
        ...entry,
        request: {
          ...entry.request,
          image: { ...entry.request.image, data: thumb, thumb: undefined },
        },
      };
    }
    const { image: _image, ...request } = entry.request;
    return { ...entry, request };
  });
};

export const saveEntries = (entries: MudrecEntry[]): void => {
  const trimmed = entriesForStorage(entries);
  const store = bucket();
  const write = (value: MudrecEntry[]) => {
    const raw = JSON.stringify(value);
    if (store) store.setItem(HISTORY_KEY, raw);
    else memory.history = raw;
  };
  try {
    write(trimmed);
  } catch {
    write(
      trimmed.map((entry) => {
        if (!entry.request.image) return entry;
        const { image: _image, ...request } = entry.request;
        return { ...entry, request };
      }),
    );
  }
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
