import { commandById } from './commands';
import type { MudrecCommandRequest, MudrecLocation, MudrecSelectionInput } from './types';

/** Попадает в JSON только у запроса из карточки ответа. */
export const MUDREC_ANSWER_SOURCE = 'mentor-answer' as const;

/** Дубль признака в тегах: реле уже хранит tags, даже если не знает source. */
export const MUDREC_ANSWER_TAG = 'ответ Мудреца';

const TAG_LIMIT = 20;

export const withAnswerTag = (tags: string[]): string[] => {
  const rest = tags.filter((tag) => tag !== MUDREC_ANSWER_TAG);
  return [MUDREC_ANSWER_TAG, ...rest].slice(0, TAG_LIMIT);
};

const finiteOrNull = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

export const parseTags = (raw: string): string[] => {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,;]+/)) {
    const tag = part.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 20) break;
  }
  return tags;
};

export const locationFromReader = (input: {
  cfi?: string;
  chapter?: string;
  page?: number;
  fraction?: number;
}): MudrecLocation => ({
  cfi: input.cfi ?? '',
  chapter: input.chapter ?? '',
  page: typeof input.page === 'number' && input.page > 0 ? input.page : null,
  percent:
    typeof input.fraction === 'number' && Number.isFinite(input.fraction)
      ? Math.round(input.fraction * 1000) / 10
      : null,
});

export const buildRequest = (
  input: MudrecSelectionInput,
  deps?: { now?: () => Date; requestId?: () => string },
): MudrecCommandRequest => {
  const command = commandById(input.command);
  if (!command) throw new Error('Неизвестная команда');
  const quote = input.quote.trim();
  if (!quote) throw new Error('Нет выделенного текста');
  const requestId = deps?.requestId ?? (() => crypto.randomUUID());
  const now = deps?.now ?? (() => new Date());
  const tags = input.tags.map((tag) => tag.trim()).filter(Boolean);
  const origin = input.origin
    ? { command: input.origin.command.trim(), quote: input.origin.quote.trim() }
    : undefined;
  const request: MudrecCommandRequest = {
    request_id: requestId(),
    command: command.label,
    quote,
    thought: input.thought.trim(),
    tags: origin ? withAnswerTag(tags) : tags,
    book: {
      title: input.book.title.trim(),
      author: input.book.author.trim(),
    },
    location: {
      cfi: input.location.cfi ?? '',
      chapter: input.location.chapter ?? '',
      page: finiteOrNull(input.location.page),
      percent: finiteOrNull(input.location.percent),
    },
    created_at: now().toISOString(),
  };
  if (!origin) return request;
  request.source = MUDREC_ANSWER_SOURCE;
  request.origin = origin;
  return request;
};
