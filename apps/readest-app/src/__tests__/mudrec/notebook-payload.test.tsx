import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  buildNotebookMudrecInput,
  notebookMudrecEnabled,
  type NotebookMudrecSource,
} from '@/mudrec/notebookPayload';
import { enqueueAndSend } from '@/mudrec/queue';
import { buildRequest } from '@/mudrec/payload';
import type { RelayFetch } from '@/mudrec/client';
import type { MudrecSelectionInput } from '@/mudrec/types';
import {
  DIARY_QUEUED_LABEL,
  DIARY_UNREACHABLE_LABEL,
  diaryActionNotice,
} from '@/mudrec/relayResult';
import MudrecComposer from '@/mudrec/ui/MudrecComposer';

const book = { title: 'Письма', author: 'Честерфилд' };
const reading = { cfi: 'epubcfi(/6/8)', chapter: 'Письмо 12', page: 40, percent: 22 };
const fixed = {
  now: () => new Date('2026-12-07T12:00:00.000Z'),
  requestId: () => '11111111-1111-4111-8111-111111111111',
};

const source = (patch: Partial<NotebookMudrecSource> = {}): NotebookMudrecSource => ({
  content: 'просто запись в блокноте',
  selectionStart: 0,
  selectionEnd: 0,
  attached: null,
  book,
  reading,
  ...patch,
});

afterEach(cleanup);

describe('блокнот → Мудрец', () => {
  it('заметка на подсветке шлёт цитату, мысль, книгу и место выделения', () => {
    const input = buildNotebookMudrecInput(
      source({
        content: 'моя мысль к этому месту',
        attached: {
          type: 'annotation',
          text: 'Человек есть мера всех вещей.',
          note: 'старая заметка',
          cfi: 'epubcfi(/6/4!/4/2)',
          page: 3,
        },
      }),
      'explain_simple',
    );

    expect(input).toMatchObject({
      command: 'explain_simple',
      quote: 'Человек есть мера всех вещей.',
      thought: 'моя мысль к этому месту',
      book,
      location: {
        cfi: 'epubcfi(/6/4!/4/2)',
        chapter: 'Письмо 12',
        page: 3,
        percent: 22,
      },
    });
    expect(buildRequest(input, fixed).command).toBe('Объяснить простыми словами');
  });

  it('пустой редактор берёт текст заметки на подсветке', () => {
    const input = buildNotebookMudrecInput(
      source({
        content: '  ',
        attached: {
          type: 'excerpt',
          text: 'цитата автора',
          note: 'заметка к выделению',
          cfi: 'epubcfi(/6/2)',
          page: 1,
        },
      }),
      'deepen',
    );
    expect(
      notebookMudrecEnabled(
        source({
          content: '  ',
          attached: {
            type: 'excerpt',
            text: 'цитата автора',
            note: 'заметка к выделению',
            cfi: 'epubcfi(/6/2)',
            page: 1,
          },
        }),
      ),
    ).toBe(true);
    expect(input.quote).toBe('цитата автора');
    expect(input.thought).toBe('заметка к выделению');
    expect(input.location.cfi).toBe('epubcfi(/6/2)');
    expect(input.location.page).toBe(1);
  });

  it('свободная заметка шлёт мысль без цитаты и текущее место книги', () => {
    const input = buildNotebookMudrecInput(source(), 'deepen');
    expect(input.quote).toBe('');
    expect(input.thought).toBe('просто запись в блокноте');
    expect(input.location).toEqual(reading);
    expect(input.book).toEqual(book);

    const request = buildRequest(input, fixed);
    expect(request.quote).toBe('');
    expect(request.thought).toBe('просто запись в блокноте');
    expect(request.book).toEqual(book);
    expect(request.location).toEqual(reading);
    expect(request.command).toBe('Разобрать и углубиться');
  });

  it('выделение в редакторе становится мыслью, цитата подсветки остаётся', () => {
    const note = 'первая фраза. вторая фраза.';
    const start = note.indexOf('вторая');
    const input = buildNotebookMudrecInput(
      source({
        content: note,
        selectionStart: start,
        selectionEnd: note.length,
        attached: {
          type: 'annotation',
          text: 'цитата автора',
          cfi: 'epubcfi(/6/2)',
          page: 2,
        },
      }),
      'steelman',
    );
    expect(input.thought).toBe('вторая фраза.');
    expect(input.quote).toBe('цитата автора');
  });

  it('пустая заметка выключена и не уходит в реле', () => {
    const empty = source({ content: '   \n', attached: null });
    expect(notebookMudrecEnabled(empty)).toBe(false);
    expect(buildNotebookMudrecInput(empty, 'deepen').thought).toBe('');
    expect(() => buildRequest(buildNotebookMudrecInput(empty, 'deepen'), fixed)).toThrow(
      'Нет выделенного текста',
    );
    const quoteOnly = source({
      content: '',
      attached: { type: 'annotation', text: 'цитата', note: '   ', cfi: 'epubcfi(/6/2)' },
    });
    expect(notebookMudrecEnabled(quoteOnly)).toBe(false);
  });

  it('закладка не подменяет свободную заметку цитатой', () => {
    const input = buildNotebookMudrecInput(
      source({
        attached: { type: 'bookmark', text: 'закладка', note: 'не мысль', cfi: 'epubcfi(/6/9)' },
      }),
      'debate',
    );
    expect(input.quote).toBe('');
    expect(input.thought).toBe('просто запись в блокноте');
    expect(input.location).toEqual(reading);
  });

  it('меню блокнота шлёт предзаполненную мысль и пустую цитату', () => {
    const sent: Array<{
      command: string;
      quote: string;
      thought: string;
      citeBook?: boolean;
    }> = [];
    render(
      <MudrecComposer
        quote=''
        initialThought='мысль из блокнота'
        book={book}
        location={reading}
        source='notebook'
        onClose={() => {}}
        onSubmit={async (input) => {
          sent.push(input);
          return { ok: true };
        }}
      />,
    );
    expect(screen.getByRole('button', { name: 'В дневник' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Разобрать и углубиться' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Спор с автором' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Стальной человек' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'В журнал ошибок мышления' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Практика на 7 дней' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Связать с прошлой мыслью' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Объяснить простыми словами' })).toBeTruthy();
    expect(screen.getByLabelText('Моя мысль')).toHaveProperty('value', 'мысль из блокнота');
    const citeBook = screen.getByRole('checkbox', { name: 'Указывать книгу в дневнике' });
    expect((citeBook as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Объяснить простыми словами' }));
    expect(sent[0]).toMatchObject({
      command: 'explain_simple',
      quote: '',
      thought: 'мысль из блокнота',
      book,
      location: reading,
    });
    expect(sent[0]?.citeBook).toBeUndefined();
  });

  it('снятая галочка оставляет книгу в карточке и помечает, что в дневник она не нужна', () => {
    const sent: MudrecSelectionInput[] = [];
    render(
      <MudrecComposer
        quote=''
        initialThought='мысль без книги'
        book={book}
        location={reading}
        source='notebook'
        onClose={() => {}}
        onSubmit={async (input) => {
          sent.push(input);
          return { ok: true };
        }}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Указывать книгу в дневнике' }));
    fireEvent.click(screen.getByRole('button', { name: 'В дневник' }));
    expect(sent[0]?.citeBook).toBe(false);
    expect(sent[0]?.book).toEqual(book);
    expect(sent[0]?.location).toEqual(reading);
  });

  it('в меню выделения галочки про книгу нет', () => {
    render(
      <MudrecComposer
        quote='цитата со страницы'
        book={book}
        location={reading}
        source='menu'
        onClose={() => {}}
        onSubmit={async () => ({ ok: true })}
      />,
    );
    expect(screen.queryByRole('checkbox', { name: 'Указывать книгу в дневнике' })).toBeNull();
  });
});

describe('«В дневник» из блокнота без цитаты', () => {
  it('реле принимает мысль и пустую цитату тем же POST /command, что и меню', async () => {
    const calls: Array<{
      url: string;
      body: { command?: string; quote?: string; thought?: string };
    }> = [];
    const fetchImpl: RelayFetch = async (url, init) => {
      calls.push({
        url: String(url),
        body: JSON.parse(init?.body ?? '{}') as {
          command?: string;
          quote?: string;
          thought?: string;
        },
      });
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    };
    const input = buildNotebookMudrecInput(
      source({ content: 'мысль из блокнота', selectionStart: 0, selectionEnd: 0 }),
      'diary',
    );
    const result = await enqueueAndSend(input, {
      relayUrl: 'http://127.0.0.1:8765',
      entries: [],
      fetchImpl,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:8765/command');
    expect(calls[0]?.body.command).toBe('В дневник');
    expect(calls[0]?.body.quote).toBe('');
    expect(calls[0]?.body.thought).toBe('мысль из блокнота');
    expect(result.entries[0]?.diaryWrite).toEqual({ state: 'written' });
    expect(result.message).toBeUndefined();
  });
});

describe('подтверждение «В дневник»', () => {
  it('успех говорит «Записано в дневник», очередь — как на карточке', () => {
    expect(diaryActionNotice({ state: 'written' })).toBe('Записано в дневник');
    expect(diaryActionNotice({ state: 'queued' })).toBe(DIARY_QUEUED_LABEL);
    expect(
      diaryActionNotice(
        { state: 'error', detail: 'Дневник не найден' },
        'Дневник не найден: D:\\notes\\day.docx',
      ),
    ).toBe('Дневник не найден: D:\\notes\\day.docx');
    expect(diaryActionNotice({ state: 'unreachable' }, DIARY_UNREACHABLE_LABEL)).toBe(
      DIARY_UNREACHABLE_LABEL,
    );
  });
});
