import { commandById } from './commands';
import { buildSynthesisPayload } from './synthesisPayload';
import type {
  MudrecCommandRequest,
  MudrecContext,
  MudrecImage,
  MudrecLocation,
  MudrecSelectionInput,
} from './types';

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
  const requestId = deps?.requestId ?? (() => crypto.randomUUID());
  const now = deps?.now ?? (() => new Date());
  if (command.id === 'synthesis') {
    if (!input.synthesis) throw new Error('Нет пары для синтеза');
    return buildSynthesisPayload({
      requestId: requestId(),
      createdAt: now().toISOString(),
      mode: input.synthesis.mode,
      cardA: input.synthesis.cardA,
      cardB: input.synthesis.cardB,
      own: input.synthesis.own,
      topic: input.synthesis.topic,
    });
  }
  const quote = input.quote.trim();
  const thought = input.thought.trim();
  const image = input.image?.data ? input.image : undefined;
  // Цитата пустая у свободной заметки: мысль её заменяет. Картинка — как раньше.
  if (!quote && !image && !thought) throw new Error('Нет выделенного текста');
  const chapter = (input.location.chapter || input.context?.chapter || '').trim();
  const tags = input.tags.map((tag) => tag.trim()).filter(Boolean);
  const origin = input.origin
    ? { command: input.origin.command.trim(), quote: input.origin.quote.trim() }
    : undefined;
  const request: MudrecCommandRequest = {
    request_id: requestId(),
    command: command.label,
    quote,
    thought,
    tags: origin ? withAnswerTag(tags) : tags,
    book: {
      title: input.book.title.trim(),
      author: input.book.author.trim(),
    },
    location: {
      cfi: input.location.cfi ?? '',
      chapter,
      page: finiteOrNull(input.location.page),
      percent: finiteOrNull(input.location.percent),
    },
    created_at: now().toISOString(),
  };
  if (input.context && Object.keys(input.context).length > 0) request.context = input.context;
  if (image) request.image = image;
  if (origin) {
    request.source = MUDREC_ANSWER_SOURCE;
    request.origin = origin;
  }
  return request;
};

/** Из context реле берёт главу, если в location её нет. Эти поля — сведения о книге. */
const BOOK_CONTEXT_KEYS = [
  'chapter',
  'toc_path',
  'section_heading',
  'book_meta',
  'progress',
] as const satisfies readonly (keyof MudrecContext)[];

/**
 * Копия запроса без книги.
 * Реле собирает строку источника из book (название и автор), location
 * (глава, страница, процент) и context.chapter и печатает её, только если она не пустая.
 * Пустые строки и null строку не создают. Карточка хранит исходный request.
 */
export const commandWithoutBook = (request: MudrecCommandRequest): MudrecCommandRequest => {
  let context: MudrecContext | undefined;
  if (request.context) {
    context = { ...request.context };
    for (const key of BOOK_CONTEXT_KEYS) delete context[key];
    if (Object.keys(context).length === 0) context = undefined;
  }
  const { context: _context, ...rest } = request;
  return {
    ...rest,
    book: { title: '', author: '' },
    location: { cfi: '', chapter: '', page: null, percent: null },
    ...(context ? { context } : {}),
  };
};

/** В реле уходит картинка без локальной миниатюры. */
export const imageForWire = (image: MudrecImage | undefined): MudrecImage | undefined => {
  if (!image?.data) return undefined;
  const { thumb: _thumb, ...wire } = image;
  return wire;
};
