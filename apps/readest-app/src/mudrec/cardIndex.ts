import type { MudrecEntry } from './types';

export type DiaryListFilter = 'all' | 'written' | 'unwritten';

export interface CardQuery {
  text: string;
  book: string;
  command: string;
  diary: DiaryListFilter;
  /** newest — сначала свежие. */
  sort: 'newest' | 'oldest';
}

export const EMPTY_CARD_QUERY: CardQuery = {
  text: '',
  book: '',
  command: '',
  diary: 'all',
  sort: 'newest',
};

export const isDiaryWritten = (entry: MudrecEntry): boolean =>
  entry.answerDiary?.state === 'written' ||
  entry.diaryWrite?.state === 'written' ||
  entry.status === 'diary';

export const cardSearchText = (entry: MudrecEntry): string =>
  [entry.request.quote, entry.request.thought, entry.answer ?? ''].join('\n').toLowerCase();

export const filterCards = (entries: MudrecEntry[], query: CardQuery): MudrecEntry[] => {
  const needle = query.text.trim().toLowerCase();
  const matched = entries.filter((entry) => {
    if (query.book && entry.request.book.title !== query.book) return false;
    if (query.command && entry.request.command !== query.command) return false;
    if (query.diary === 'written' && !isDiaryWritten(entry)) return false;
    if (query.diary === 'unwritten' && isDiaryWritten(entry)) return false;
    if (needle && !cardSearchText(entry).includes(needle)) return false;
    return true;
  });
  return [...matched].sort((a, b) => {
    const order =
      a.request.created_at < b.request.created_at
        ? -1
        : a.request.created_at > b.request.created_at
          ? 1
          : 0;
    return query.sort === 'oldest' ? order : -order;
  });
};

export const stepIndex = (index: number, delta: number, length: number): number => {
  if (length <= 0) return -1;
  const next = index + delta;
  if (next < 0) return 0;
  if (next >= length) return length - 1;
  return next;
};

/**
 * Главный текст карточки. Цитата, если она есть: кавычки и подпись «Моя мысль» остаются.
 * Без цитаты мысль сама становится этим текстом, без пустых «».
 */
export const cardLead = (
  quote: string,
  thought: string,
): { text: string; quoted: boolean } | null => {
  const primary = quote.trim();
  if (primary) return { text: primary, quoted: true };
  const note = thought.trim();
  if (note) return { text: note, quoted: false };
  return null;
};

export const shortQuote = (quote: string, limit = 80): string => {
  const flat = quote.replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  return `${flat.slice(0, limit - 1)}…`;
};

export const cardStamp = (iso: string): string => {
  if (iso.length < 16) return iso;
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
};
