import type { DiaryWrite, MentorState } from './types';

export const DIARY_WRITING_LABEL = 'Записываю…';
export const DIARY_QUEUED_LABEL = 'В очереди: дневник открыт в Word';
export const DIARY_ERROR_LABEL = 'Не записано';
export const DIARY_UNREACHABLE_LABEL = 'Не записано: реле не отвечает';

export const MENTOR_QUEUED_TEXT = 'Мудрец сейчас недоступен. Вопрос сохранён и уйдёт сам, подожди';
export const MENTOR_AUTH_LABEL = 'Нужно обновить ключ Мудреца';
export const MENTOR_SLOW_TEXT =
  'Мудрец долго думает или недоступен, ответ придёт, как только появится';
export const MENTOR_RELAY_DOWN_LABEL = 'Реле не запущено';

const MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

const pick = (value: object, key: string): unknown => (value as { [key: string]: unknown })[key];

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

export const diaryNotFoundToast = (path: string): string => `Дневник не найден: ${path}`;

/**
 * Успешный ответ POST /command для «В дневник».
 * Нет поля `diary` — старое реле: считаем, что запись легла.
 */
export const diaryWriteFromBody = (body: unknown): DiaryWrite => {
  if (!body || typeof body !== 'object' || !('diary' in body)) return { state: 'written' };
  const diary = pick(body, 'diary');
  if (diary === 'written') return { state: 'written' };
  if (diary === 'queued') return { state: 'queued' };
  if (diary === 'error') {
    const path = text(pick(body, 'diary_path'));
    const message = text(pick(body, 'message'));
    const detail = message ?? (path ? diaryNotFoundToast(path) : undefined);
    return {
      state: 'error',
      ...(detail ? { detail } : {}),
      ...(path ? { path } : {}),
    };
  }
  const detail = text(pick(body, 'message'));
  return { state: 'error', ...(detail ? { detail } : {}) };
};

/** Уведомление: при пути — «Дневник не найден», иначе текст реле. */
export const diaryToast = (write: DiaryWrite): string | undefined => {
  if (write.state !== 'error') return undefined;
  if (!write.path) return write.detail;
  return diaryNotFoundToast(write.path);
};

export interface ParsedMentor {
  state: MentorState;
  nextRetryAt?: string;
  message?: string;
  answer?: string;
}

/**
 * null — поля `mentor` нет, это старое реле.
 * `answered` приходит с GET /status, POST его обычно не шлёт.
 */
export const mentorFromBody = (body: unknown): ParsedMentor | null => {
  if (!body || typeof body !== 'object' || !('mentor' in body)) return null;
  const mentor = pick(body, 'mentor');
  const message = text(pick(body, 'message'));
  const nextRetryAt = text(pick(body, 'next_retry_at'));
  const answer = text(pick(body, 'answer'));
  if (mentor === 'sent') return { state: 'sent', ...(message ? { message } : {}) };
  if (mentor === 'queued_offline') {
    return {
      state: 'queued_offline',
      ...(nextRetryAt ? { nextRetryAt } : {}),
      ...(message ? { message } : {}),
    };
  }
  if (mentor === 'auth_error') return { state: 'auth_error', ...(message ? { message } : {}) };
  if (mentor === 'answered') {
    return { state: 'answered', ...(answer ? { answer } : {}), ...(message ? { message } : {}) };
  }
  return null;
};

/** Часы следующей попытки в UTC, чтобы подпись не зависела от пояса машины. */
export const formatRetryClock = (iso: string | undefined): string | undefined => {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  const month = MONTHS[date.getUTCMonth()] ?? '';
  return `${date.getUTCDate()} ${month}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
};

export const mentorQueuedCaption = (nextRetryAt: string | undefined): string => {
  const clock = formatRetryClock(nextRetryAt);
  return clock ? `${MENTOR_QUEUED_TEXT} Следующая попытка: ${clock}` : MENTOR_QUEUED_TEXT;
};
