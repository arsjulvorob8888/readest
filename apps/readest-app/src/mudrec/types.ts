import type { MudrecCommandId } from './commands';

export interface MudrecBookRef {
  title: string;
  author: string;
}

/** `page` и `percent` есть всегда: число, либо null, если позиция неизвестна. */
export interface MudrecLocation {
  cfi: string;
  chapter: string;
  page: number | null;
  percent: number | null;
}

/** Фрагмент взят из карточки ответа, а не со страницы книги. */
export interface MudrecAnswerOrigin {
  command: string;
  quote: string;
}

export interface MudrecCommandRequest {
  request_id: string;
  command: string;
  quote: string;
  thought: string;
  tags: string[];
  book: MudrecBookRef;
  location: MudrecLocation;
  created_at: string;
  /**
   * Только запрос из карточки. Книжный запрос это поле не шлёт.
   * Реле, которое поле не знает, может его отбросить: пометка дублируется тегом.
   */
  source?: 'mentor-answer';
  /** Команда и цитата родительской карточки. */
  origin?: MudrecAnswerOrigin;
}

export type MudrecStatus = 'pending' | 'answered' | 'diary' | 'error';

export interface MudrecAnswer {
  request_id: string;
  status: MudrecStatus;
  answer?: string;
  error?: string;
}

export interface MudrecEntry {
  request: MudrecCommandRequest;
  status: MudrecStatus;
  delivery: 'queued' | 'sent';
  answer?: string;
  error?: string;
  notice?: string;
}

export interface MudrecSelectionInput {
  command: MudrecCommandId;
  quote: string;
  thought: string;
  tags: string[];
  book: MudrecBookRef;
  location: MudrecLocation;
  /** Есть только у выделения внутри карточки ответа. */
  origin?: MudrecAnswerOrigin;
}

export const MUDREC_STATUSES: readonly MudrecStatus[] = ['pending', 'answered', 'diary', 'error'];
