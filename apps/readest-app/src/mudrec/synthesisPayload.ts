import { SYNTHESIS_COMMAND } from './commands';
import type { MudrecCommandRequest, MudrecEntry, SynthesisMode, SynthesisSideWire } from './types';

const BODY_LIMIT = 64 * 1024;

interface FieldLimits {
  quote: number;
  thought: number;
  book: number;
  chapter: number;
  cfi: number;
  answer: number;
  own: number;
}

const MAX_LIMITS: FieldLimits = {
  quote: 4000,
  thought: 4000,
  book: 4000,
  chapter: 4000,
  cfi: 4000,
  answer: 2000,
  own: 8000,
};

const TOPIC_LIMIT = 200;

export interface SynthesisPayloadInput {
  requestId: string;
  createdAt: string;
  mode: SynthesisMode;
  cardA: MudrecEntry;
  cardB: MudrecEntry | null;
  /** Только поле «своя мысль». Мысль карточки B сюда не подставляется. */
  own?: string;
  /** Вариант «С темой»: в теле будет `b: null` и эта строка. */
  topic?: string;
}

const clip = (value: string | undefined, max: number): string | undefined => {
  if (typeof value !== 'string' || max <= 0) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
};

/** `Z` на конце — это UTC. Реле ждёт числовой сдвиг. */
export const isoWithOffset = (value: string): string =>
  value.endsWith('Z') ? `${value.slice(0, -1)}+00:00` : value;

const finite = (value: number | null | undefined): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const textField = (value: string | undefined, max: number): string => clip(value, max) ?? '';

/** Сторона всегда несёт цитату, мысль, ответ, книгу и место. Пустая строка остаётся полем. */
const sideFrom = (card: MudrecEntry, limits: FieldLimits): SynthesisSideWire => {
  const page = finite(card.request.location.page);
  const percent = finite(card.request.location.percent);
  return {
    request_id: card.request.request_id,
    quote: textField(card.request.quote, limits.quote),
    thought: textField(card.request.thought, limits.thought),
    answer: textField(card.answer, limits.answer),
    book: {
      title: textField(card.request.book.title, limits.book),
      author: textField(card.request.book.author, limits.book),
    },
    location: {
      cfi: textField(card.request.location.cfi, limits.cfi),
      chapter: textField(card.request.location.chapter, limits.chapter),
      ...(page !== undefined ? { page } : {}),
      ...(percent !== undefined ? { percent } : {}),
    },
  };
};

const assemble = (input: SynthesisPayloadInput, limits: FieldLimits): MudrecCommandRequest => {
  const own = clip(input.own, limits.own);
  const topic = clip(input.topic, TOPIC_LIMIT);
  const page = finite(input.cardA.request.location.page);
  const percent = finite(input.cardA.request.location.percent);
  const synthesis: MudrecCommandRequest['synthesis'] = {
    mode: input.mode,
    a: sideFrom(input.cardA, limits),
  };
  if (topic) {
    synthesis.b = null;
    synthesis.topic = topic;
  } else if (input.mode !== 'continue' && input.cardB) {
    synthesis.b = sideFrom(input.cardB, limits);
  }
  if (own) synthesis.own = own;
  return {
    request_id: input.requestId,
    command: SYNTHESIS_COMMAND.label,
    quote: clip(input.cardA.request.quote, limits.quote) ?? '',
    thought: own ?? '',
    tags: [],
    book: {
      title: clip(input.cardA.request.book.title, limits.book) ?? '',
      author: clip(input.cardA.request.book.author, limits.book) ?? '',
    },
    location: {
      cfi: clip(input.cardA.request.location.cfi, limits.cfi) ?? '',
      chapter: clip(input.cardA.request.location.chapter, limits.chapter) ?? '',
      page: page ?? null,
      percent: percent ?? null,
    },
    created_at: isoWithOffset(input.createdAt),
    synthesis,
  };
};

const shrink = (limits: FieldLimits): FieldLimits => ({
  quote: Math.floor(limits.quote * 0.7),
  thought: Math.floor(limits.thought * 0.7),
  book: Math.floor(limits.book * 0.7),
  chapter: Math.floor(limits.chapter * 0.7),
  cfi: Math.floor(limits.cfi * 0.7),
  answer: Math.floor(limits.answer * 0.7),
  own: Math.floor(limits.own * 0.7),
});

export const synthesisBodyBytes = (payload: MudrecCommandRequest): number =>
  new TextEncoder().encode(JSON.stringify(payload)).length;

/** Тело POST /command для «Синтез мыслей». Только разрешённые ключи, не длиннее 64 КБ. */
export const buildSynthesisPayload = (input: SynthesisPayloadInput): MudrecCommandRequest => {
  let limits = { ...MAX_LIMITS };
  let payload = assemble(input, limits);
  for (let step = 0; step < 16 && synthesisBodyBytes(payload) > BODY_LIMIT; step += 1) {
    limits = shrink(limits);
    payload = assemble(input, limits);
  }
  return payload;
};
