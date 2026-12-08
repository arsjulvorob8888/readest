import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { RelayFetch } from '@/mudrec/client';
import { COMMAND_RETRY_BACKOFF_MS } from '@/mudrec/messages';
import { enqueueAndSend, retryQueued } from '@/mudrec/queue';
import { buildRequest, commandWithoutBook } from '@/mudrec/payload';
import { loadEntries, saveEntries } from '@/mudrec/storage';
import type { MudrecContext, MudrecEntry, MudrecSelectionInput } from '@/mudrec/types';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import { MudrecFullscreen } from '@/mudrec/ui/MudrecFullscreen';
import { MudrecSynthesis } from '@/mudrec/ui/MudrecSynthesis';

const NOW = Date.parse('2026-12-07T12:00:00.000Z');
const fixed = {
  now: () => new Date(NOW),
  requestId: () => '11111111-1111-4111-8111-111111111111',
};
const book = { title: 'Письма', author: 'Честерфилд' };
const reading = { cfi: 'epubcfi(/6/8)', chapter: 'Письмо 12', page: 40, percent: 22 };
const THOUGHT = '«Трудности готовят обычных людей к необычной судьбе.» М. Аврелий';

const thoughtInput = (patch: Partial<MudrecSelectionInput> = {}): MudrecSelectionInput => ({
  command: 'diary',
  quote: '',
  thought: THOUGHT,
  tags: ['заметка'],
  book,
  location: reading,
  ...patch,
});

const entryFrom = (input: MudrecSelectionInput): MudrecEntry => ({
  request: buildRequest(input, fixed),
  status: 'diary',
  delivery: 'sent',
  diaryWrite: { state: 'written' },
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('карточка без цитаты', () => {
  it('мысль из блокнота — основной текст, пустых кавычек и подписи «Моя мысль» нет', () => {
    render(<MudrecEntryList entries={[entryFrom(thoughtInput())]} />);
    const quote = document.querySelector('.mudrec-quote');
    expect(quote?.textContent).toBe(THOUGHT);
    expect(quote?.classList.contains('mudrec-selectable')).toBe(true);
    expect(document.querySelector('.mudrec-note')).toBeNull();
    expect(document.body.textContent?.includes('Моя мысль')).toBe(false);
    expect(document.body.textContent?.match(/«/g)).toEqual(['«']);
  });

  it('пробелы вместо цитаты не рисуют пустые «»', () => {
    const entry = entryFrom(thoughtInput());
    entry.request = { ...entry.request, quote: '   ' };
    render(<MudrecEntryList entries={[entry]} />);
    expect(document.querySelector('.mudrec-quote')?.textContent).toBe(THOUGHT);
    expect(document.querySelector('.mudrec-note')).toBeNull();
  });

  it('если есть и цитата, и мысль, цитата остаётся главной', () => {
    render(
      <MudrecEntryList
        entries={[
          entryFrom(
            thoughtInput({
              quote: 'Человек есть мера всех вещей.',
              thought: 'родилась в заметке',
            }),
          ),
        ]}
      />,
    );
    expect(document.querySelector('.mudrec-quote')?.textContent).toBe(
      '«Человек есть мера всех вещей.»',
    );
    expect(document.querySelector('.mudrec-note')?.textContent).toBe(
      'Моя мысль: родилась в заметке',
    );
  });

  it('в полном виде и в синтезе мысль заметна, а книга карточки на месте', () => {
    const entry = entryFrom(thoughtInput({ command: 'explain_simple' }));
    render(<MudrecFullscreen entries={[entry]} onClose={() => {}} />);
    expect(document.querySelector('.mudrec-compact-btn')?.textContent).toContain(THOUGHT);
    expect(document.querySelector('.mudrec-compact-btn')?.textContent).toContain('Письма');
    expect(document.querySelector('.mudrec-full-detail .mudrec-quote')?.textContent).toBe(THOUGHT);

    cleanup();
    render(<MudrecSynthesis entries={[entry]} onSubmit={async () => ({ ok: true })} />);
    const side = screen.getByTestId('mudrec-synthesis-A');
    expect(side.querySelector('.mudrec-quote')?.textContent).toBe(THOUGHT);
    expect(side.textContent).toContain('Письма');
    expect(side.textContent).not.toContain('Моя мысль');
  });
});

describe('дневник без книги', () => {
  const context: MudrecContext = {
    before: 'абзац до',
    after: 'абзац после',
    full_quote: 'целиком',
    chapter: 'Глава из контекста',
    section_heading: 'Заголовок раздела',
    toc_path: ['Часть', 'Глава'],
    book_meta: { title: 'Письма', authors: ['Честерфилд'] },
    progress: { page: 40, percent: 22, section: 3 },
    recent_highlights: [{ quote: 'другая выдержка' }],
  };

  const readBody = (init: { body?: string } | undefined) =>
    JSON.parse(init?.body ?? '{}') as {
      book?: { title?: string; author?: string };
      location?: { cfi?: string; chapter?: string; page?: number | null; percent?: number | null };
      context?: MudrecContext;
      quote?: string;
      thought?: string;
      citeBook?: boolean;
      diaryOmitsBook?: boolean;
    };

  it('снятая галочка не отдаёт реле книгу, карточка её хранит', async () => {
    const calls: ReturnType<typeof readBody>[] = [];
    const fetchImpl: RelayFetch = async (_url, init) => {
      calls.push(readBody(init));
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    };
    const result = await enqueueAndSend(thoughtInput({ context, citeBook: false }), {
      relayUrl: 'http://127.0.0.1:8765',
      entries: [],
      fetchImpl,
      now: () => new Date(NOW),
      requestId: fixed.requestId,
    });
    const wire = calls[0];
    expect(wire?.book).toEqual({ title: '', author: '' });
    expect(wire?.location).toEqual({ cfi: '', chapter: '', page: null, percent: null });
    expect(wire?.context).toEqual({
      before: 'абзац до',
      after: 'абзац после',
      full_quote: 'целиком',
      recent_highlights: [{ quote: 'другая выдержка' }],
    });
    expect(wire?.quote).toBe('');
    expect(wire?.thought).toBe(THOUGHT);
    expect(wire).not.toHaveProperty('citeBook');
    expect(wire).not.toHaveProperty('diaryOmitsBook');

    const card = result.entries[0];
    expect(card?.diaryOmitsBook).toBe(true);
    expect(card?.request.book).toEqual(book);
    expect(card?.request.location).toEqual(reading);
    expect(card?.request.context?.chapter).toBe('Глава из контекста');
    expect(card?.request.context?.book_meta?.title).toBe('Письма');
  });

  it('глава только в context тоже не уходит, а на карточке остаётся', async () => {
    const calls: ReturnType<typeof readBody>[] = [];
    const fetchImpl: RelayFetch = async (_url, init) => {
      calls.push(readBody(init));
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    };
    const result = await enqueueAndSend(
      thoughtInput({
        citeBook: false,
        location: { cfi: 'epubcfi(/6/2)', chapter: '', page: null, percent: null },
        context: { chapter: 'Только из контекста' },
      }),
      {
        relayUrl: 'http://127.0.0.1:8765',
        entries: [],
        fetchImpl,
        now: () => new Date(NOW),
        requestId: fixed.requestId,
      },
    );
    expect(calls[0]?.location?.chapter).toBe('');
    expect(calls[0]?.context).toBeUndefined();
    expect(result.entries[0]?.request.location.chapter).toBe('Только из контекста');
    expect(result.entries[0]?.request.context?.chapter).toBe('Только из контекста');
  });

  it('повтор из очереди снова без книги, и после перезагрузки карточка её не теряет', async () => {
    const calls: ReturnType<typeof readBody>[] = [];
    const fetchImpl: RelayFetch = async (_url, init) => {
      calls.push(readBody(init));
      if (calls.length === 1) {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
      }
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    };
    const first = await enqueueAndSend(thoughtInput({ context, citeBook: false }), {
      relayUrl: 'http://127.0.0.1:8765',
      entries: [],
      fetchImpl,
      now: () => new Date(NOW),
      requestId: fixed.requestId,
    });
    expect(first.entries[0]?.request.book).toEqual(book);
    expect(first.entries[0]?.diaryOmitsBook).toBe(true);
    expect(calls[0]?.book).toEqual({ title: '', author: '' });
    expect(calls[0]?.location?.chapter).toBe('');
    expect(calls[0]?.context).not.toHaveProperty('chapter');

    saveEntries(first.entries);
    const loaded = loadEntries();
    expect(loaded[0]?.diaryOmitsBook).toBe(true);
    expect(loaded[0]?.request.book).toEqual(book);
    expect(loaded[0]?.request.location.chapter).toBe('Письмо 12');

    const retried = await retryQueued(
      loaded,
      'http://127.0.0.1:8765',
      fetchImpl,
      undefined,
      NOW + COMMAND_RETRY_BACKOFF_MS[0],
    );
    expect(calls[1]?.book).toEqual({ title: '', author: '' });
    expect(calls[1]?.location).toEqual({ cfi: '', chapter: '', page: null, percent: null });
    expect(calls[1]?.context?.chapter).toBeUndefined();
    expect(calls[1]?.context?.book_meta).toBeUndefined();
    expect(retried[0]?.request.book).toEqual(book);
    expect(retried[0]?.request.location).toEqual(reading);
    expect(retried[0]?.diaryOmitsBook).toBe(true);
  });

  it('включённая галочка по-прежнему отправляет книгу и главу из context', async () => {
    const calls: ReturnType<typeof readBody>[] = [];
    const fetchImpl: RelayFetch = async (_url, init) => {
      calls.push(readBody(init));
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    };
    const result = await enqueueAndSend(thoughtInput({ context }), {
      relayUrl: 'http://127.0.0.1:8765',
      entries: [],
      fetchImpl,
      now: () => new Date(NOW),
      requestId: fixed.requestId,
    });
    expect(calls[0]?.book).toEqual(book);
    expect(calls[0]?.location).toEqual(reading);
    expect(calls[0]?.context?.chapter).toBe('Глава из контекста');
    expect(calls[0]?.context?.book_meta?.title).toBe('Письма');
    expect(result.entries[0]?.diaryOmitsBook).toBeUndefined();
    expect(result.entries[0]?.request.book).toEqual(book);
  });

  it('копия для реле не портит запрос карточки', () => {
    const request = buildRequest(thoughtInput({ context }), fixed);
    const wire = commandWithoutBook(request);
    expect(request.book).toEqual(book);
    expect(request.location).toEqual(reading);
    expect(request.context?.chapter).toBe('Глава из контекста');
    expect(wire.book).toEqual({ title: '', author: '' });
    expect(wire.context?.chapter).toBeUndefined();
    expect(wire).not.toHaveProperty('diaryOmitsBook');
  });
});
