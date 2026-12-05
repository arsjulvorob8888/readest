/**
 * Цитата и ответ карточки выделяются внутри select-none боковой панели,
 * и по выделению открывается то же меню «Мудрец».
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import { MUDREC_COMMANDS } from '@/mudrec/commands';
import { buildRequest } from '@/mudrec/payload';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry } from '@/mudrec/types';
import MudrecPanel from '@/mudrec/ui/MudrecPanel';
import '@/styles/globals.css';

const entry = (): MudrecEntry => ({
  request: buildRequest(
    {
      command: 'explain_simple',
      quote: 'Человек есть мера всех вещей.',
      thought: '',
      tags: [],
      book: { title: 'Алиса', author: 'Кэрролл' },
      location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 },
    },
    {
      now: () => new Date('2026-12-04T20:00:00.000Z'),
      requestId: () => '11111111-1111-4111-8111-111111111111',
    },
  ),
  status: 'answered',
  delivery: 'sent',
  answer: 'Мысль может родиться прямо в ответе наставника, а не только в книге.',
});

const selectSnippet = (element: Element, snippet: string) => {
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

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  useMudrecStore.setState({
    entries: [],
    relayUrl: 'http://127.0.0.1:8765',
    hydrated: false,
    relayUnreachable: false,
  });
});

describe('выделение в карточке Мудреца', () => {
  it('текст ответа выделяется внутри select-none и открывает меню', async () => {
    await page.viewport(440, 760);
    useMudrecStore.setState({
      entries: [entry()],
      relayUrl: 'http://127.0.0.1:8765',
      hydrated: true,
      relayUnreachable: false,
    });
    render(
      <div className='select-none' style={{ width: 440, minHeight: 760 }}>
        <MudrecPanel />
      </div>,
    );
    const answer = document.querySelector('.mudrec-answer');
    const quote = document.querySelector('.mudrec-quote');
    expect(answer).toBeTruthy();
    expect(quote).toBeTruthy();
    expect(getComputedStyle(answer!).userSelect).toBe('text');
    expect(getComputedStyle(quote!).userSelect).toBe('text');

    selectSnippet(answer!, 'родиться прямо');
    answer!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));

    const menu = await screen.findByTestId('mudrec-composer');
    expect(menu.getAttribute('data-source')).toBe('card');
    expect(screen.getAllByTestId('mudrec-command')).toHaveLength(MUDREC_COMMANDS.length);
    expect(screen.getByRole('button', { name: 'Копировать' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Закрыть' })).toBeTruthy();
  });
});
