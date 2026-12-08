/**
 * Шапка карточки в узкой панели не накладывает подписи, а «Свернуть»
 * в полном виде остаётся у правого края окна.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';

import type { MudrecCommandId } from '@/mudrec/commands';
import { buildRequest } from '@/mudrec/payload';
import type { MudrecEntry } from '@/mudrec/types';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import { MudrecFullscreen } from '@/mudrec/ui/MudrecFullscreen';
import '@/styles/globals.css';

const book = { title: 'Письма', author: 'Честерфилд' };
const location = { cfi: 'epubcfi(/6/4)', chapter: 'VII', page: 20, percent: 12 };

const entry = (
  command: MudrecCommandId,
  id: string,
  patch: Partial<MudrecEntry> = {},
): MudrecEntry => ({
  request: buildRequest(
    {
      command,
      quote: 'Трудности готовят обычных людей к необычной судьбе.',
      thought: '',
      tags: [],
      book,
      location,
    },
    { now: () => new Date('2026-12-08T08:00:00.000Z'), requestId: () => id },
  ),
  status: 'answered',
  delivery: 'sent',
  answer: 'Короткий ответ наставника.',
  ...patch,
});

const cards = (): MudrecEntry[] => [
  entry('diary', '11111111-1111-4111-8111-111111111111', {
    status: 'diary',
    answer: undefined,
    diaryWrite: { state: 'written' },
  }),
  entry('explain_simple', '22222222-2222-4222-8222-222222222222', { edited: true }),
  entry('deepen', '33333333-3333-4333-8333-333333333333', {
    answerDiary: { state: 'queued', message: 'дневник открыт в Word' },
  }),
  entry('debate', '44444444-4444-4444-8444-444444444444', {
    answerDiary: { state: 'error', message: 'Дневник не найден' },
  }),
  entry('error_journal', '55555555-5555-4555-8555-555555555555', {
    status: 'pending',
    answer: undefined,
  }),
  entry('steelman', '66666666-6666-4666-8666-666666666666', {
    status: 'diary',
    answerDiary: { state: 'written' },
    diaryStale: true,
  }),
];

interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
  w: number;
  h: number;
}

const boxOf = (node: { getBoundingClientRect: () => DOMRect }): Box => {
  const rect = node.getBoundingClientRect();
  return {
    l: rect.left,
    t: rect.top,
    r: rect.right,
    b: rect.bottom,
    w: rect.width,
    h: rect.height,
  };
};

const textBox = (el: Element): Box => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return boxOf(range);
};

const overlaps = (a: Box, b: Box) => {
  const x = Math.min(a.r, b.r) - Math.max(a.l, b.l);
  const y = Math.min(a.b, b.b) - Math.max(a.t, b.t);
  return x > 1 && y > 1;
};

const headerProblems = (root: ParentNode) => {
  const problems: string[] = [];
  for (const card of root.querySelectorAll('.mudrec-card')) {
    const cardBox = boxOf(card);
    const controls = [
      ...card.querySelectorAll(
        '.mudrec-command, .mudrec-edited, .mudrec-card-tools button, .mudrec-badge, .mudrec-meta-side button',
      ),
    ].map((el) => ({
      el,
      name: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 48),
      box: boxOf(el),
      text: textBox(el),
    }));
    for (const item of controls) {
      if (item.text.w <= 1) continue;
      if (item.text.l < cardBox.l - 1 || item.text.r > cardBox.r + 1) {
        problems.push(`${item.name} вылезает из карточки`);
      }
      if (item.text.r > item.box.r + 1.5 || item.text.l < item.box.l - 1.5) {
        problems.push(`${item.name} не помещается в свою кнопку`);
      }
    }
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i]!;
        const b = controls[j]!;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (overlaps(a.box, b.box) || (a.text.w > 1 && overlaps(a.text, b.box))) {
          problems.push(`«${a.name}» наезжает на «${b.name}»`);
        }
      }
    }
  }
  return problems;
};

afterEach(() => {
  cleanup();
});

describe('шапка карточки Мудреца', () => {
  it.each([300, 420, 680])('при ширине %ipx подписи не наезжают друг на друга', async (width) => {
    await page.viewport(Math.max(width + 40, 800), 900);
    const view = render(
      <div className='mudrec-panel' style={{ width }}>
        <MudrecEntryList entries={cards()} />
      </div>,
    );
    expect(headerProblems(view.container)).toEqual([]);
  });
});

describe('полноэкранный «Свернуть»', () => {
  it.each([
    390, 800, 1280, 1600,
  ])('при ширине %ipx кнопка целиком у правого края', async (width) => {
    await page.viewport(width, 700);
    render(
      <>
        <div style={{ width: 4000, height: 20 }} />
        <MudrecFullscreen entries={cards()} onClose={() => {}} />
      </>,
    );
    const button = document.querySelector('button[aria-label="Свернуть"]');
    expect(button).toBeTruthy();
    const box = boxOf(button!);
    const text = textBox(button!);
    expect(button!.textContent).toBe('Свернуть');
    expect(button!.classList.contains('mudrec-icon-btn')).toBe(false);
    expect(text.w).toBeGreaterThan(40);
    expect(text.l).toBeGreaterThanOrEqual(box.l - 1);
    expect(text.r).toBeLessThanOrEqual(box.r + 1);
    expect(box.l).toBeGreaterThanOrEqual(0);
    expect(box.r).toBeLessThanOrEqual(window.innerWidth);
    expect(text.r).toBeLessThanOrEqual(window.innerWidth);
    expect(box.r).toBeGreaterThan(window.innerWidth - 24);
  });
});
