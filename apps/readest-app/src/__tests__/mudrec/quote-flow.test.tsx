import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildRequest } from '@/mudrec/payload';
import {
  clearHeldQuote,
  forgetQuoteIfOtherBook,
  getHeldQuote,
  holdQuote,
} from '@/mudrec/quoteHold';
import { stitchQuotes } from '@/mudrec/quoteJoin';
import { readMudrecCardSelection } from '@/mudrec/selection';
import type { MudrecEntry } from '@/mudrec/types';
import MudrecComposer from '@/mudrec/ui/MudrecComposer';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';

afterEach(() => {
  cleanup();
  clearHeldQuote();
  window.getSelection()?.removeAllRanges();
});

const selectInside = (element: Element, snippet: string) => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const value = node.textContent ?? '';
    const at = value.indexOf(snippet);
    if (at !== -1) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + snippet.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return;
    }
    node = walker.nextNode();
  }
  throw new Error(`нет «${snippet}»`);
};

describe('склейка цитаты через страницу', () => {
  it('склеивает перенос и мягкий дефис, обычные куски соединяет пробелом', () => {
    expect(stitchQuotes(['жес-', 'токой насмешкой'])).toBe('жестокой насмешкой');
    expect(stitchQuotes(['жес\u00AD', 'токой'])).toBe('жестокой');
    expect(stitchQuotes(['конец страницы.', 'Следующая фраза.'])).toBe(
      'конец страницы. Следующая фраза.',
    );
    expect(stitchQuotes(['раз', 'два', 'три'])).toBe('раз два три');
  });

  it('окно показывает целую цитату, C запоминает начало, правка уходит в команду', () => {
    const sent: string[] = [];
    const onClose = vi.fn();
    render(
      <MudrecComposer
        quote='токой'
        priorPieces={['жес-']}
        book={{ title: 'Письма', author: 'Честерфилд' }}
        bookKey='book-1'
        location={{ cfi: 'epubcfi(/6/4)', chapter: 'Письмо 1', page: 1, percent: 1 }}
        source='menu'
        onClose={onClose}
        onSubmit={async (input) => {
          sent.push(input.quote);
          return { ok: true };
        }}
      />,
    );
    expect(screen.getByTestId('mudrec-quote-preview').textContent).toContain('жестокой');

    fireEvent.keyDown(window, { key: 'c' });
    expect(onClose).toHaveBeenCalled();
    expect(getHeldQuote()?.pieces).toEqual(['жестокой']);
    expect(getHeldQuote()?.location.cfi).toBe('epubcfi(/6/4)');
    expect(getHeldQuote()?.bookKey).toBe('book-1');

    clearHeldQuote();
    onClose.mockClear();
    cleanup();
    render(
      <MudrecComposer
        quote='исходная'
        book={{ title: 'Письма', author: 'Честерфилд' }}
        location={{ cfi: '', chapter: '', page: null, percent: null }}
        source='menu'
        onClose={onClose}
        onSubmit={async (input) => {
          sent.push(input.quote);
          return { ok: true };
        }}
      />,
    );
    fireEvent.click(screen.getByTestId('mudrec-quote-preview'));
    const field = screen.getByTestId('mudrec-quote-edit');
    fireEvent.change(field, { target: { value: 'исправленная цитата' } });
    fireEvent.keyDown(field, { key: '1' });
    expect(sent).toEqual([]);
    fireEvent.keyDown(window, { key: '2' });
    expect(sent).toEqual(['исправленная цитата']);
  });

  it('чужая книга не подхватывает начало', () => {
    holdQuote({
      bookKey: 'book-1',
      title: 'Письма',
      author: 'Честерфилд',
      pieces: ['начало'],
      location: { cfi: 'epubcfi(/6/2)', chapter: 'I', page: 1, percent: 1 },
      book: { title: 'Письма', author: 'Честерфилд' },
    });
    forgetQuoteIfOtherBook('book-2');
    expect(getHeldQuote()).toBeNull();
  });
});

describe('текст карточки выделяется', () => {
  it('«Моя мысль», цитата и ответ доступны для меню Мудреца', () => {
    const request = buildRequest(
      {
        command: 'explain_simple',
        quote: 'Человек есть мера всех вещей.',
        thought: 'родилась в заметке',
        tags: [],
        book: { title: 'Алиса', author: 'Кэрролл' },
        location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 },
      },
      {
        now: () => new Date('2026-12-04T20:00:00.000Z'),
        requestId: () => '11111111-1111-4111-8111-111111111111',
      },
    );
    const entry: MudrecEntry = {
      request,
      status: 'answered',
      delivery: 'sent',
      answer: 'Ответ наставника целиком.',
    };
    render(
      <div className='select-none' onPointerDown={vi.fn()}>
        <MudrecEntryList entries={[entry]} />
      </div>,
    );
    const thought = document.querySelector('.mudrec-note');
    const quote = document.querySelector('.mudrec-quote');
    const answer = document.querySelector('.mudrec-answer');
    expect(thought?.classList.contains('mudrec-selectable')).toBe(true);
    expect(thought?.getAttribute('data-mudrec-selectable')).toBe('');
    expect(quote?.getAttribute('data-mudrec-selectable')).toBe('');
    expect(answer?.getAttribute('data-mudrec-selectable')).toBe('');

    const parent = thought?.parentElement?.parentElement;
    const bubbled = vi.fn();
    parent?.addEventListener('pointerdown', bubbled);
    thought?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(bubbled).not.toHaveBeenCalled();

    selectInside(thought!, 'в заметке');
    expect(readMudrecCardSelection()).toEqual({
      requestId: request.request_id,
      text: 'в заметке',
    });
  });
});
