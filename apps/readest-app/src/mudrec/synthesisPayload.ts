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

export interface SynthesisPayloadInput {
  requestId: string;
  createdAt: string;
  mode: SynthesisMode;
  cardA: MudrecEntry;
  cardB: MudrecEntry | null;
  own?: string;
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

const sideFrom = (card: MudrecEntry, limits: FieldLimits): SynthesisSideWire => {
  const side: SynthesisSideWire = { request_id: card.request.request_id };
  const quote = clip(card.request.quote, limits.quote);
  const thought = clip(card.request.thought, limits.thought);
  const answer = clip(card.answer, limits.answer);
  if (quote) side.quote = quote;
  if (thought) side.thought = thought;
  if (answer) side.answer = answer;
  const title = clip(card.request.book.title, limits.book);
  const author = clip(card.request.book.author, limits.book);
  if (title || author) {
    side.book = {
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
    };
  }
  const cfi = clip(card.request.location.cfi, limits.cfi);
  const chapter = clip(card.request.location.chapter, limits.chapter);
  const page = finite(card.request.location.page);
  const percent = finite(card.request.location.percent);
  if (cfi || chapter || page !== undefined || percent !== undefined) {
    side.location = {
      ...(cfi ? { cfi } : {}),
      ...(chapter ? { chapter } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(percent !== undefined ? { percent } : {}),
    };
  }
  return side;
};

const assemble = (input: SynthesisPayloadInput, limits: FieldLimits): MudrecCommandRequest => {
  const own = clip(input.own, limits.own);
  const page = finite(input.cardA.request.location.page);
  const percent = finite(input.cardA.request.location.percent);
  const synthesis: MudrecCommandRequest['synthesis'] = {
    mode: input.mode,
    a: sideFrom(input.cardA, limits),
  };
  if (input.mode !== 'continue' && input.cardB) synthesis.b = sideFrom(input.cardB, limits);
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
