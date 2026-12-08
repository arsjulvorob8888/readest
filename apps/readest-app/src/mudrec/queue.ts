import {
  fetchAnswers,
  fetchStatus,
  postCommand,
  readRelayAnswer,
  type DiarySaveResult,
  type RelayFetch,
} from './client';
import { commandById } from './commands';
import {
  COMMAND_RETRY_BACKOFF_MS,
  COMMAND_RETRY_LIMIT,
  DIARY_RATE_LIMIT_LABEL,
  HISTORY_LIMIT,
  MENTOR_SLOW_AFTER_MS,
  MENTOR_STATUS_POLL_MS,
  RELAY_DOWN_MESSAGE,
  RELAY_POST_TIMEOUT_MS,
} from './messages';
import { buildRequest, commandWithoutBook } from './payload';
import { bumpSynthesisCounts } from './storage';
import {
  DIARY_NOT_QUEUED_LABEL,
  DIARY_UNREACHABLE_LABEL,
  MENTOR_AUTH_LABEL,
  MENTOR_ERROR_LABEL,
  diaryToast,
  diaryWriteFromBody,
  mentorFromBody,
  readAnswerDiary,
  type ParsedMentor,
} from './relayResult';
import { MudrecRelayError } from './relayUrl';
import type { DiaryWrite, MudrecAnswer, MudrecEntry, MudrecSelectionInput } from './types';

const DIARY_COMMAND = commandById('diary')?.label ?? 'В дневник';

/** В реле уходит копия без книги, карточка хранит исходный request. */
const requestForRelay = (
  request: MudrecEntry['request'],
  omitBook: boolean | undefined,
): MudrecEntry['request'] => (omitBook ? commandWithoutBook(request) : request);

const cap = (entries: MudrecEntry[]): MudrecEntry[] => entries.slice(0, HISTORY_LIMIT);

const isDiary = (entry: MudrecEntry) => entry.request.command === DIARY_COMMAND;

/** `queued` не терминален: реле само дописывает дневник, читалка обязана переспросить GET /status. */
const terminalDiary = (entry: MudrecEntry) =>
  entry.diaryWrite?.state === 'error' ||
  (entry.diaryWrite?.state === 'unreachable' && entry.delivery === 'sent');

export const pendingSince = (entries: MudrecEntry[]): string | null => {
  const stamps = entries
    .filter(
      (entry) => entry.delivery === 'sent' && entry.status === 'pending' && !terminalDiary(entry),
    )
    .map((entry) => entry.request.created_at)
    .sort();
  return stamps[0] ?? null;
};

export const hasMudrecWork = (entries: MudrecEntry[]): boolean =>
  entries.some((entry) => {
    if (entry.diaryWrite?.state === 'writing') return false;
    if (terminalDiary(entry)) return false;
    if (entry.mentor?.state === 'auth_error' || entry.mentor?.state === 'error') return false;
    if (entry.mentor?.state === 'answered' && entry.answer) return false;
    return entry.delivery === 'queued' || (entry.delivery === 'sent' && entry.status === 'pending');
  });

export const applyMentor = (entry: MudrecEntry, parsed: ParsedMentor, now: number): MudrecEntry => {
  const sentAt =
    entry.mentor?.state === 'sent' && entry.mentor.sentAt
      ? entry.mentor.sentAt
      : new Date(now).toISOString();
  if (parsed.state === 'queued_offline') {
    return {
      ...entry,
      status: 'pending',
      delivery: 'sent',
      notice: undefined,
      error: undefined,
      mentor: {
        state: 'queued_offline',
        ...(parsed.nextRetryAt ? { nextRetryAt: parsed.nextRetryAt } : {}),
        ...(parsed.message ? { message: parsed.message } : {}),
        checkedAt: now,
        relayDown: false,
      },
    };
  }
  if (parsed.state === 'auth_error') {
    return {
      ...entry,
      status: 'error',
      delivery: 'sent',
      error: MENTOR_AUTH_LABEL,
      notice: undefined,
      mentor: {
        state: 'auth_error',
        ...(parsed.message ? { message: parsed.message } : {}),
        relayDown: false,
      },
    };
  }
  if (parsed.state === 'error') {
    return {
      ...entry,
      status: 'error',
      delivery: 'sent',
      error: parsed.message || MENTOR_ERROR_LABEL,
      notice: undefined,
      mentor: {
        state: 'error',
        ...(parsed.message ? { message: parsed.message } : {}),
        relayDown: false,
      },
    };
  }
  if (parsed.state === 'answered' && parsed.answer) {
    return {
      ...entry,
      status: 'answered',
      answer: parsed.answer,
      delivery: 'sent',
      error: undefined,
      notice: undefined,
      mentor: { state: 'answered', sentAt: entry.mentor?.sentAt ?? sentAt, relayDown: false },
    };
  }
  if (parsed.state === 'answered') {
    return {
      ...entry,
      status: entry.answer ? 'answered' : 'pending',
      delivery: 'sent',
      error: undefined,
      notice: undefined,
      mentor: { state: 'answered', sentAt: entry.mentor?.sentAt ?? sentAt, relayDown: false },
    };
  }
  if (parsed.state === 'relay_down') {
    return {
      ...entry,
      mentor: {
        ...(entry.mentor ?? { state: 'relay_down' }),
        state: 'relay_down',
        relayDown: true,
      },
    };
  }
  return {
    ...entry,
    status: entry.status === 'answered' ? 'answered' : 'pending',
    delivery: 'sent',
    error: undefined,
    notice: undefined,
    mentor: { state: 'sent', sentAt, relayDown: false },
  };
};

const withDiary = (
  entry: MudrecEntry,
  write: DiaryWrite,
  delivery: MudrecEntry['delivery'],
): MudrecEntry => {
  if (write.state === 'written') {
    return {
      ...entry,
      delivery,
      status: 'diary',
      diaryWrite: write,
      notice: undefined,
      error: undefined,
    };
  }
  if (write.state === 'queued') {
    return {
      ...entry,
      delivery,
      status: 'pending',
      diaryWrite: write,
      notice: undefined,
      error: undefined,
    };
  }
  if (write.state === 'error') {
    return {
      ...entry,
      delivery,
      status: 'error',
      diaryWrite: write,
      notice: undefined,
      error: undefined,
    };
  }
  return {
    ...entry,
    delivery,
    status: delivery === 'queued' ? 'pending' : 'error',
    diaryWrite: { state: 'unreachable' },
    notice: undefined,
    error: undefined,
  };
};

const withoutAnswerDiary = (entry: MudrecEntry): MudrecEntry => {
  const { answerDiary: _drop, ...rest } = entry;
  return rest;
};

/** Поле diary у ответа. Для команды «В дневник» его нет: там свой diaryWrite. */
const withAnswerDiary = (entry: MudrecEntry, answer: MudrecAnswer): MudrecEntry => {
  if (isDiary(entry) || !answer.diary) return entry;
  if (answer.diary === 'none') return withoutAnswerDiary(entry);
  if (answer.diary === 'error' || answer.diary === 'queued') {
    return {
      ...entry,
      answerDiary: {
        state: answer.diary,
        ...(answer.diaryMessage ? { message: answer.diaryMessage } : {}),
      },
    };
  }
  return { ...entry, answerDiary: { state: answer.diary } };
};

/** queued у команды «В дневник» обновляется тем же полем diary, что и ответ. */
const queuedDiaryWriteFromAnswer = (entry: MudrecEntry, answer: MudrecAnswer): MudrecEntry => {
  if (answer.diary === 'written') return withDiary(entry, { state: 'written' }, 'sent');
  if (answer.diary === 'error') {
    return withDiary(
      entry,
      { state: 'error', ...(answer.diaryMessage ? { detail: answer.diaryMessage } : {}) },
      'sent',
    );
  }
  if (answer.diary === 'queued' && answer.diaryMessage) {
    return withDiary(entry, { state: 'queued', detail: answer.diaryMessage }, entry.delivery);
  }
  return entry;
};

const withAnswerDiaryBody = (entry: MudrecEntry, body: unknown): MudrecEntry => {
  if (isDiary(entry)) return entry;
  const read = readAnswerDiary(body);
  if (read.kind === 'absent') return entry;
  if (read.kind === 'none') return withoutAnswerDiary(entry);
  return { ...entry, answerDiary: read.diary };
};

/** Локальная правка не затирается ответом реле. */
const keepLocalEdit = (before: MudrecEntry, after: MudrecEntry): MudrecEntry => {
  if (!before.edited) return after;
  return {
    ...after,
    edited: true,
    ...(before.diaryStale ? { diaryStale: true } : {}),
    answer: before.answer,
    request: {
      ...after.request,
      quote: before.request.quote,
      thought: before.request.thought,
    },
  };
};

export const omitDeleted = (entries: MudrecEntry[], deleted: ReadonlySet<string>): MudrecEntry[] =>
  entries.filter((entry) => !deleted.has(entry.request.request_id));

export const applyAnswers = (entries: MudrecEntry[], answers: MudrecAnswer[]): MudrecEntry[] => {
  const byId = new Map(answers.map((answer) => [answer.request_id, answer]));
  return entries.map((entry) => {
    const answer = byId.get(entry.request.request_id);
    if (!answer) return entry;
    if (entry.diaryWrite?.state === 'queued') {
      return keepLocalEdit(entry, queuedDiaryWriteFromAnswer(entry, answer));
    }
    if (answer.status === 'pending') return keepLocalEdit(entry, withAnswerDiary(entry, answer));
    if (
      entry.diaryWrite &&
      entry.diaryWrite.state !== 'writing' &&
      entry.diaryWrite.state !== 'written'
    ) {
      return entry;
    }
    const tellsResult = answer.status === 'answered' || answer.status === 'diary';
    if (
      (entry.mentor?.state === 'queued_offline' || entry.mentor?.state === 'auth_error') &&
      !tellsResult
    ) {
      return keepLocalEdit(entry, withAnswerDiary(entry, answer));
    }
    if (isDiary(entry) && (entry.diaryWrite?.state === 'written' || answer.status === 'diary')) {
      return keepLocalEdit(entry, {
        ...entry,
        status: 'diary',
        answer: answer.answer ?? entry.answer,
        error: undefined,
        notice: undefined,
        delivery: 'sent',
      });
    }
    const status = !isDiary(entry) && answer.status === 'diary' ? 'answered' : answer.status;
    return keepLocalEdit(
      entry,
      withAnswerDiary(
        {
          ...entry,
          status,
          answer: answer.answer,
          error: status === 'error' ? answer.error || 'Ошибка реле' : undefined,
          notice: undefined,
          delivery: 'sent',
          mentor: entry.mentor
            ? {
                ...entry.mentor,
                state: status === 'answered' ? 'answered' : entry.mentor.state,
                relayDown: false,
              }
            : undefined,
        },
        answer,
      ),
    );
  });
};

export interface SendResult {
  entries: MudrecEntry[];
  message?: string;
}

const withTimeout = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new MudrecRelayError('timeout', 0, true)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** 2xx уже был. Повтор POST /command для этого request_id запрещён. */
const markAccepted = (entry: MudrecEntry): MudrecEntry => {
  const { postRetryAt: _drop, ...rest } = entry;
  return { ...rest, accepted: true };
};

/**
 * Повтор только после обрыва сети, таймаута или 5xx.
 * 200 с diary_error сюда не попадает: это уже принятый ответ.
 */
const isCommandRetry = (error: unknown): boolean => {
  if (error instanceof MudrecRelayError) {
    return error.status === 0 || error.status === 408 || error.status >= 500;
  }
  return true;
};

/** Следующая попытка по расписанию. После лимита карточка больше не в очереди. */
const scheduleRetry = (entry: MudrecEntry, now: number): MudrecEntry => {
  const postAttempts = (entry.postAttempts ?? 0) + 1;
  const delay = COMMAND_RETRY_BACKOFF_MS[postAttempts - 1];
  if (postAttempts >= COMMAND_RETRY_LIMIT || delay === undefined) {
    const { postRetryAt: _drop, ...rest } = entry;
    return { ...rest, postAttempts, delivery: 'sent' };
  }
  return { ...entry, postAttempts, delivery: 'queued', postRetryAt: now + delay };
};

const postDue = (entry: MudrecEntry, now: number): boolean => {
  if (entry.accepted) return false;
  if (entry.delivery !== 'queued') return false;
  if (entry.diaryWrite?.state === 'writing') return false;
  if ((entry.postAttempts ?? 0) >= COMMAND_RETRY_LIMIT) return false;
  if (typeof entry.postRetryAt === 'number' && now < entry.postRetryAt) return false;
  return true;
};

const answerText = (body: unknown, mentor: ParsedMentor | null): string | undefined => {
  if (mentor?.answer) return mentor.answer;
  const read = readRelayAnswer(body);
  if (!read?.answer) return undefined;
  if (read.status === 'answered' || read.status === 'diary') return read.answer;
  return undefined;
};

/**
 * POST иногда говорит mentor=answered, но текст лежит только в GET /status.
 * Без текста карточку нельзя переводить в sent: иначе она навсегда «долго думает».
 */
const mentorFromCommand = async (
  body: unknown,
  relayUrl: string,
  requestId: string,
  fetchImpl?: RelayFetch,
): Promise<ParsedMentor | null> => {
  const mentor = mentorFromBody(body);
  const inline = answerText(body, mentor);
  if (inline)
    return {
      state: 'answered',
      answer: inline,
      ...(mentor?.message ? { message: mentor.message } : {}),
    };
  const relay = readRelayAnswer(body);
  const answeredWithoutText = mentor?.state === 'answered' || relay?.status === 'answered';
  if (!answeredWithoutText) return mentor;
  try {
    const statusBody = await fetchStatus(relayUrl, requestId, fetchImpl);
    const follow = mentorFromBody(statusBody);
    const answer = answerText(statusBody, follow);
    if (answer) {
      return { state: 'answered', answer, ...(follow?.message ? { message: follow.message } : {}) };
    }
    if (follow?.state === 'error' || follow?.state === 'auth_error') return follow;
    return mentor ?? { state: 'answered' };
  } catch {
    return mentor ?? { state: 'answered' };
  }
};

const dropRelayMarks = (entry: MudrecEntry): MudrecEntry => {
  const { mentor: _mentor, diaryWrite: _diary, ...rest } = entry;
  return { ...rest, status: 'pending', notice: undefined };
};

export const enqueueAndSend = async (
  input: MudrecSelectionInput,
  options: {
    relayUrl: string;
    entries: MudrecEntry[];
    fetchImpl?: RelayFetch;
    now?: () => Date;
    requestId?: () => string;
    onPending?: (entries: MudrecEntry[]) => void;
    timeoutMs?: number;
  },
): Promise<SendResult> => {
  const request = buildRequest(input, { now: options.now, requestId: options.requestId });
  const omitBook = input.citeBook === false;
  if (request.synthesis) {
    const ids = [request.synthesis.a.request_id];
    if (request.synthesis.b?.request_id) ids.push(request.synthesis.b.request_id);
    bumpSynthesisCounts(ids);
  }
  const diary = request.command === DIARY_COMMAND;
  const base: MudrecEntry = {
    request,
    status: 'pending',
    delivery: 'queued',
    ...(omitBook ? { diaryOmitsBook: true } : {}),
    ...(diary ? { diaryWrite: { state: 'writing' } } : {}),
  };
  const listed = cap([base, ...options.entries]);
  if (diary) options.onPending?.(listed);
  const timeoutMs = options.timeoutMs ?? RELAY_POST_TIMEOUT_MS;
  const nowMs = (options.now ?? (() => new Date()))().getTime();
  try {
    const body = await withTimeout(
      postCommand(options.relayUrl, requestForRelay(request, omitBook), options.fetchImpl),
      timeoutMs,
    );
    if (diary) {
      const write = diaryWriteFromBody(body);
      return {
        entries: cap([markAccepted(withDiary(base, write, 'sent')), ...options.entries]),
        message: diaryToast(write),
      };
    }
    const mentor = await mentorFromCommand(
      body,
      options.relayUrl,
      request.request_id,
      options.fetchImpl,
    );
    if (mentor) {
      const entry = applyMentor(base, mentor, nowMs);
      const message =
        mentor.state === 'auth_error'
          ? MENTOR_AUTH_LABEL
          : mentor.state === 'error'
            ? entry.error
            : undefined;
      return {
        entries: cap([markAccepted(entry), ...options.entries]),
        message,
      };
    }
    return { entries: cap([markAccepted({ ...base, delivery: 'sent' }), ...options.entries]) };
  } catch (error) {
    if (!isCommandRetry(error)) {
      const message = error instanceof Error ? error.message : DIARY_UNREACHABLE_LABEL;
      if (diary) {
        return {
          entries: cap([withDiary(base, { state: 'unreachable' }, 'sent'), ...options.entries]),
          message: DIARY_UNREACHABLE_LABEL,
        };
      }
      return {
        entries: cap([
          { ...base, delivery: 'sent', status: 'error', error: message },
          ...options.entries,
        ]),
        message,
      };
    }
    const failed = scheduleRetry(base, nowMs);
    if (diary) {
      return {
        entries: cap([
          withDiary(failed, { state: 'unreachable' }, failed.delivery),
          ...options.entries,
        ]),
        message: failed.delivery === 'queued' ? RELAY_DOWN_MESSAGE : DIARY_UNREACHABLE_LABEL,
      };
    }
    const stopped = failed.delivery === 'sent';
    return {
      entries: cap([
        {
          ...failed,
          notice: undefined,
          ...(stopped ? { status: 'error' as const, error: RELAY_DOWN_MESSAGE } : {}),
          mentor: { state: 'relay_down' as const, relayDown: true },
        },
        ...options.entries,
      ]),
      message: RELAY_DOWN_MESSAGE,
    };
  }
};

export const retryQueued = async (
  entries: MudrecEntry[],
  relayUrl: string,
  fetchImpl?: RelayFetch,
  timeoutMs: number = RELAY_POST_TIMEOUT_MS,
  now: number = Date.now(),
): Promise<MudrecEntry[]> => {
  const next: MudrecEntry[] = [];
  for (const entry of entries) {
    if (!postDue(entry, now)) {
      next.push(entry);
      continue;
    }
    try {
      const body = await withTimeout(
        postCommand(relayUrl, requestForRelay(entry.request, entry.diaryOmitsBook), fetchImpl),
        timeoutMs,
      );
      if (isDiary(entry)) {
        next.push(
          markAccepted(
            withDiary({ ...entry, notice: undefined }, diaryWriteFromBody(body), 'sent'),
          ),
        );
        continue;
      }
      const mentor = await mentorFromCommand(body, relayUrl, entry.request.request_id, fetchImpl);
      if (mentor) {
        next.push(markAccepted(applyMentor({ ...entry, notice: undefined }, mentor, now)));
        continue;
      }
      next.push(markAccepted({ ...dropRelayMarks(entry), delivery: 'sent' }));
    } catch (error) {
      if (!isCommandRetry(error)) {
        const message = error instanceof Error ? error.message : DIARY_UNREACHABLE_LABEL;
        next.push(
          isDiary(entry)
            ? withDiary(entry, { state: 'unreachable' }, 'sent')
            : { ...entry, delivery: 'sent', status: 'error', error: message, notice: undefined },
        );
        continue;
      }
      const failed = scheduleRetry(entry, now);
      if (isDiary(entry)) {
        next.push(withDiary(failed, { state: 'unreachable' }, failed.delivery));
        continue;
      }
      const stopped = failed.delivery === 'sent';
      next.push({
        ...failed,
        notice: undefined,
        ...(stopped ? { status: 'error' as const, error: RELAY_DOWN_MESSAGE } : {}),
        mentor: { state: 'relay_down' as const, relayDown: true },
      });
    }
  }
  return next;
};

const checkedDue = (checked: number | undefined, now: number): boolean =>
  typeof checked !== 'number' || now - checked >= MENTOR_STATUS_POLL_MS;

/**
 * GET /status: очередь офлайн — сразу, sent — только после 10 минут
 * (страховка, если GET /answers не принёс текст).
 */
const statusDue = (entry: MudrecEntry, now: number): boolean => {
  if (entry.delivery !== 'sent' || isDiary(entry) || terminalDiary(entry)) return false;
  const mentor = entry.mentor;
  if (!mentor) return false;
  if (mentor.state === 'queued_offline') return checkedDue(mentor.checkedAt, now);
  if (mentor.state === 'answered' && !entry.answer) return checkedDue(mentor.checkedAt, now);
  if (mentor.state !== 'sent' || entry.status !== 'pending') return false;
  const sentAt = Date.parse(mentor.sentAt ?? '');
  if (!Number.isFinite(sentAt) || now - sentAt < MENTOR_SLOW_AFTER_MS) return false;
  return checkedDue(mentor.checkedAt, now);
};

export const pullMentorStatus = async (
  entries: MudrecEntry[],
  relayUrl: string,
  fetchImpl?: RelayFetch,
  now: number = Date.now(),
): Promise<MudrecEntry[]> => {
  const next: MudrecEntry[] = [];
  for (const entry of entries) {
    if (!statusDue(entry, now)) {
      next.push(entry);
      continue;
    }
    try {
      const body = await fetchStatus(relayUrl, entry.request.request_id, fetchImpl);
      const mentor = mentorFromBody(body);
      const textAnswer = answerText(body, mentor);
      let updated: MudrecEntry;
      if (textAnswer) {
        updated = applyMentor(entry, { state: 'answered', answer: textAnswer }, now);
      } else if (mentor?.state === 'error' || mentor?.state === 'auth_error') {
        updated = applyMentor(entry, mentor, now);
      } else if (mentor) {
        updated = applyMentor(entry, mentor, now);
      } else {
        updated = {
          ...entry,
          mentor: {
            ...entry.mentor,
            state: entry.mentor?.state ?? 'queued_offline',
            relayDown: false,
            checkedAt: now,
          },
        };
      }
      if (updated.status === 'pending' && updated.mentor && updated.mentor.checkedAt !== now) {
        updated = { ...updated, mentor: { ...updated.mentor, checkedAt: now, relayDown: false } };
      }
      next.push(withAnswerDiaryBody(updated, body));
    } catch {
      const state =
        entry.mentor?.state === 'sent' || entry.mentor?.state === 'answered'
          ? entry.mentor.state
          : 'queued_offline';
      next.push({
        ...entry,
        mentor: {
          state,
          ...(entry.mentor?.sentAt ? { sentAt: entry.mentor.sentAt } : {}),
          ...(entry.mentor?.nextRetryAt ? { nextRetryAt: entry.mentor.nextRetryAt } : {}),
          ...(entry.mentor?.message ? { message: entry.mentor.message } : {}),
          relayDown: true,
          checkedAt: now,
        },
      });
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

const diaryQueued = (entry: MudrecEntry): boolean =>
  entry.answerDiary?.state === 'queued' || entry.diaryWrite?.state === 'queued';

export const hasDiaryQueue = (entries: MudrecEntry[]): boolean => entries.some(diaryQueued);

const rateLimitedBody = (body: unknown): boolean => {
  if (!body || typeof body !== 'object') return false;
  return (body as { diary_error?: unknown }).diary_error === 'rate_limited';
};

const messageOf = (body: unknown): string | undefined => {
  if (!body || typeof body !== 'object') return undefined;
  const message = (body as { message?: unknown }).message;
  return typeof message === 'string' && message.length > 0 ? message : undefined;
};

/**
 * GET /status?id= для карточек в очереди.
 * diary:written проходит через withDiary, error становится терминальным, queued остаётся в опросе.
 */
export const pullDiaryStatus = async (
  entries: MudrecEntry[],
  relayUrl: string,
  fetchImpl?: RelayFetch,
): Promise<{ entries: MudrecEntry[]; retrySoon: boolean }> => {
  let retrySoon = false;
  const next: MudrecEntry[] = [];
  for (const entry of entries) {
    if (entry.diaryWrite?.state !== 'queued' && entry.answerDiary?.state !== 'queued') {
      next.push(entry);
      continue;
    }
    try {
      const body = await fetchStatus(relayUrl, entry.request.request_id, fetchImpl);
      if (rateLimitedBody(body)) {
        retrySoon = true;
        next.push(applyDiaryField(entry, 'queued', messageOf(body) || DIARY_RATE_LIMIT_LABEL));
        continue;
      }
      const read = readAnswerDiary(body);
      if (read.kind === 'none') {
        next.push(clearFalseQueue(entry));
        continue;
      }
      if (read.kind !== 'set') {
        next.push(entry);
        continue;
      }
      next.push(applyDiaryField(entry, read.diary.state, read.diary.message));
    } catch (error) {
      if (error instanceof MudrecRelayError && error.status === 429) {
        retrySoon = true;
        next.push(queuedAfterRateLimit(entry));
        continue;
      }
      if (error instanceof MudrecRelayError && error.status === 404) {
        next.push(clearFalseQueue(entry));
        continue;
      }
      next.push(entry);
    }
  }
  return { entries: next, retrySoon };
};

const queuedAfterRateLimit = (entry: MudrecEntry): MudrecEntry =>
  applyDiaryField(entry, 'queued', DIARY_RATE_LIMIT_LABEL);

/** Реле не держит очередь: diary none или 404. rate_limited сюда не попадает. */
const clearFalseQueue = (entry: MudrecEntry): MudrecEntry => {
  let next = entry;
  if (entry.diaryWrite?.state === 'queued') {
    next = withDiary(next, { state: 'error', detail: DIARY_NOT_QUEUED_LABEL }, 'sent');
  }
  if (next.answerDiary?.state === 'queued') next = withoutAnswerDiary(next);
  return next;
};

const applyDiaryField = (
  entry: MudrecEntry,
  state: 'written' | 'queued' | 'error',
  message?: string,
): MudrecEntry => {
  let next = entry;
  if (entry.diaryWrite?.state === 'queued') {
    if (state === 'written') next = withDiary(next, { state: 'written' }, 'sent');
    else if (state === 'error') {
      next = withDiary(next, { state: 'error', ...(message ? { detail: message } : {}) }, 'sent');
    } else if (message && message !== entry.diaryWrite.detail) {
      next = withDiary(next, { state: 'queued', detail: message }, next.delivery);
    }
  }
  if (entry.answerDiary?.state === 'queued' && next.answerDiary?.state === 'queued') {
    if (state === 'written' || state === 'error' || message !== entry.answerDiary.message) {
      next = {
        ...next,
        answerDiary: { state, ...(message ? { message } : {}) },
      };
    }
  }
  return next;
};

/** На свежую карточку переносится только смена очереди, локальная правка остаётся. */
export const applyDiaryQueueUpdate = (latest: MudrecEntry, refreshed: MudrecEntry): MudrecEntry => {
  let next = latest;
  if (latest.diaryWrite?.state === 'queued' && refreshed.diaryWrite) {
    if (refreshed.diaryWrite.state === 'written') {
      next = {
        ...next,
        status: 'diary',
        delivery: 'sent',
        diaryWrite: { state: 'written' },
        error: undefined,
        notice: undefined,
      };
    } else if (refreshed.diaryWrite.state === 'error') {
      next = {
        ...next,
        status: 'error',
        diaryWrite: refreshed.diaryWrite,
        error: undefined,
        notice: undefined,
      };
    } else if (refreshed.diaryWrite.detail !== latest.diaryWrite.detail) {
      next = { ...next, diaryWrite: refreshed.diaryWrite };
    }
  }
  if (latest.answerDiary?.state === 'queued') {
    const diary = refreshed.answerDiary;
    const same =
      diary?.state === latest.answerDiary.state && diary?.message === latest.answerDiary.message;
    if (!same) {
      if (diary) next = { ...next, answerDiary: diary };
      else next = withoutAnswerDiary(next);
    }
  }
  return next;
};

/** Повтор POST /diary/save. У команды «В дневник» плашка живёт в diaryWrite. */
export const entryAfterDiarySave = (entry: MudrecEntry, result: DiarySaveResult): MudrecEntry => {
  if (result.retrySoon) {
    if (entry.diaryWrite?.state === 'queued') return queuedAfterRateLimit(entry);
    if (entry.answerDiary?.state === 'queued') {
      return {
        ...entry,
        answerDiary: { state: 'queued', message: result.message || DIARY_RATE_LIMIT_LABEL },
      };
    }
    return { ...entry, notice: result.message || DIARY_RATE_LIMIT_LABEL };
  }
  const wrote = result.state === 'written' || result.state === 'queued';
  if (isDiary(entry) && entry.diaryWrite?.state === 'queued') {
    const write: DiaryWrite =
      result.state === 'written'
        ? { state: 'written' }
        : result.state === 'queued'
          ? { state: 'queued', ...(result.message ? { detail: result.message } : {}) }
          : { state: 'error', ...(result.message ? { detail: result.message } : {}) };
    const saved = withDiary(entry, write, 'sent');
    return wrote ? { ...saved, diaryStale: false } : saved;
  }
  return {
    ...entry,
    ...(wrote ? { diaryStale: false } : {}),
    answerDiary: {
      state: result.state,
      ...(result.message ? { message: result.message } : {}),
    },
  };
};
