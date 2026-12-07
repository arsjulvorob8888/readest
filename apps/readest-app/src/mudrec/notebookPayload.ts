import type { MudrecCommandId } from './commands';
import type { MudrecBookRef, MudrecLocation, MudrecSelectionInput } from './types';

/** Заметка на подсветке или выдержке. Закладка цитатой не считается. */
export interface NotebookAttachedNote {
  type?: string;
  text?: string;
  note?: string;
  cfi?: string;
  page?: number;
}

export interface NotebookMudrecSource {
  /** Текст в редакторе блокнота. */
  content: string;
  selectionStart: number;
  selectionEnd: number;
  attached: NotebookAttachedNote | null;
  book: MudrecBookRef;
  reading: MudrecLocation;
  tags?: string[];
}

const LINKED_NOTE = new Set(['annotation', 'excerpt']);

const linkedNote = (attached: NotebookAttachedNote | null): attached is NotebookAttachedNote =>
  !!attached && LINKED_NOTE.has(attached.type ?? '');

/** Мысль: выделение в редакторе, иначе весь текст. Пустой редактор берёт заметку подсветки. */
export const notebookMudrecThought = (source: NotebookMudrecSource): string => {
  const content = source.content ?? '';
  if (linkedNote(source.attached) && !content.trim()) {
    return (source.attached.note ?? '').trim();
  }
  if (source.selectionStart !== source.selectionEnd) {
    const from = Math.max(0, Math.min(source.selectionStart, source.selectionEnd, content.length));
    const to = Math.min(content.length, Math.max(source.selectionStart, source.selectionEnd));
    return content.slice(from, to).trim();
  }
  return content.trim();
};

export const notebookMudrecEnabled = (source: NotebookMudrecSource): boolean =>
  notebookMudrecThought(source).length > 0;

const locationFor = (source: NotebookMudrecSource): MudrecLocation => {
  if (!linkedNote(source.attached)) return source.reading;
  const page = source.attached.page;
  return {
    cfi: source.attached.cfi || source.reading.cfi,
    chapter: source.reading.chapter,
    page: typeof page === 'number' && page > 0 ? page : source.reading.page,
    percent: source.reading.percent,
  };
};

export const buildNotebookMudrecInput = (
  source: NotebookMudrecSource,
  command: MudrecCommandId,
): MudrecSelectionInput => ({
  command,
  quote: linkedNote(source.attached) ? (source.attached.text ?? '').trim() : '',
  thought: notebookMudrecThought(source),
  tags: source.tags ?? [],
  book: source.book,
  location: locationFor(source),
});
