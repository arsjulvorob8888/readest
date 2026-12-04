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

export interface MudrecCommandRequest {
  request_id: string;
  command: string;
  quote: string;
  thought: string;
  tags: string[];
  book: MudrecBookRef;
  location: MudrecLocation;
  created_at: string;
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
}

export const MUDREC_STATUSES: readonly MudrecStatus[] = ['pending', 'answered', 'diary', 'error'];
