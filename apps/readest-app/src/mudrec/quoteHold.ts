import type { MudrecAnswerOrigin, MudrecBookRef, MudrecContext, MudrecLocation } from './types';

/** Начало цитаты, которое ждёт продолжение на следующей странице. */
export interface HeldQuote {
  bookKey?: string;
  title: string;
  author: string;
  pieces: string[];
  location: MudrecLocation;
  context?: MudrecContext;
  origin?: MudrecAnswerOrigin;
  book: MudrecBookRef;
}

let held: HeldQuote | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

export const subscribeHeldQuote = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const getHeldQuote = (): HeldQuote | null => held;

export const holdQuote = (next: HeldQuote) => {
  held = next;
  emit();
};

export const clearHeldQuote = () => {
  if (!held) return;
  held = null;
  emit();
};

const sameBook = (
  item: HeldQuote,
  bookKey: string | undefined,
  book: { title: string; author: string },
): boolean => {
  if (bookKey && item.bookKey) return item.bookKey === bookKey;
  return item.title === book.title && item.author === book.author;
};

/** Куски этой книги. Чужая книга сюда не попадает. */
export const heldForBook = (
  bookKey: string | undefined,
  book: { title: string; author: string },
): HeldQuote | null => {
  if (!held) return null;
  return sameBook(held, bookKey, book) ? held : null;
};

/** Смена книги сбрасывает начало. */
export const forgetQuoteIfOtherBook = (bookKey: string) => {
  if (held?.bookKey && held.bookKey !== bookKey) clearHeldQuote();
};

export const mergeHeldContext = (
  first: MudrecContext | undefined,
  last: MudrecContext | undefined,
  full: string,
): MudrecContext | undefined => {
  if (!first && !last && !full) return undefined;
  return {
    ...(last ?? {}),
    ...(first ?? {}),
    before: first?.before ?? last?.before,
    after: last?.after ?? first?.after,
    chapter: first?.chapter ?? last?.chapter,
    toc_path: first?.toc_path ?? last?.toc_path,
    ...(full ? { full_quote: full } : {}),
  };
};
