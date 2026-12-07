import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { filterCards, isDiaryWritten, stepIndex } from '@/mudrec/cardIndex';
import { postDiarySave, type RelayFetch } from '@/mudrec/client';
import { buildRequest } from '@/mudrec/payload';
import { applyAnswers, omitDeleted } from '@/mudrec/queue';
import { loadDeletedIds, loadEntries } from '@/mudrec/storage';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry } from '@/mudrec/types';
import { MUDREC_VIEWS, readyMudrecViews } from '@/mudrec/views';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';

afterEach(() => {
  cleanup();
  localStorage.clear();
  useMudrecStore.setState({
    entries: [],
    relayUrl: 'http://127.0.0.1:8765',
    hydrated: false,
    relayUnreachable: false,
  });
});

const entry = (patch: Partial<MudrecEntry> = {}): MudrecEntry => ({
  request: buildRequest(
    {
      command: 'deepen',
      quote: 'исходная цитата',
      thought: 'исходная мысль',
      tags: [],
      book: { title: 'Письма', author: 'Честерфилд' },
      location: { cfi: 'epubcfi(/6/4)', chapter: 'I', page: 2, percent: 4 },
    },
    {
      now: () => new Date('2026-12-04T20:00:00.000Z'),
      requestId: () => '11111111-1111-4111-8111-111111111111',
    },
  ),
  status: 'answered',
  delivery: 'sent',
  answer: 'исходный ответ',
  ...patch,
});

describe('правка и удаление карточки', () => {
  it('сохраняет правку локально и не даёт ответу реле её затереть', () => {
    const card = entry();
    useMudrecStore.setState({
      entries: [card],
      relayUrl: 'http://127.0.0.1:8765',
      hydrated: true,
      relayUnreachable: false,
    });
    useMudrecStore.getState().updateCard(card.request.request_id, {
      quote: 'новая цитата',
      thought: 'новая мысль',
      answer: 'новый ответ',
    });
    const saved = useMudrecStore.getState().entries[0];
    expect(saved?.edited).toBe(true);
    expect(saved?.diaryStale).toBe(true);
    expect(saved?.request.quote).toBe('новая цитата');
    const echoed = applyAnswers(
      [saved!],
      [{ request_id: card.request.request_id, status: 'answered', answer: 'из реле' }],
    );
    expect(echoed[0]?.answer).toBe('новый ответ');
    expect(echoed[0]?.request.quote).toBe('новая цитата');
    expect(loadEntries()[0]?.edited).toBe(true);
  });

  it('удаляет только локально и не возвращает карточку из опроса', () => {
    const card = entry();
    useMudrecStore.setState({
      entries: [card],
      relayUrl: 'http://127.0.0.1:8765',
      hydrated: true,
      relayUnreachable: false,
    });
    const removed = useMudrecStore.getState().deleteCard(card.request.request_id);
    expect(useMudrecStore.getState().entries).toHaveLength(0);
    expect(loadDeletedIds()).toContain(card.request.request_id);
    expect(omitDeleted([card], new Set(loadDeletedIds()))).toHaveLength(0);
    useMudrecStore.getState().restoreCard(removed!);
    expect(useMudrecStore.getState().entries).toHaveLength(1);
    expect(loadDeletedIds()).not.toContain(card.request.request_id);
  });

  it('показывает подтверждение, правку и повторную запись исправленного', () => {
    const card = entry({ answerDiary: { state: 'written' }, diaryStale: true, edited: true });
    render(
      <MudrecEntryList
        entries={[card]}
        onDelete={() => {}}
        onUpdate={() => {}}
        onSaveDiary={async () => {}}
      />,
    );
    expect(screen.getByText('изменено')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Редактировать' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Удалить карточку' })).toBeTruthy();
    expect(screen.getByTestId('mudrec-rewrite-diary')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить карточку' }));
    expect(
      screen.getByText('Удалить карточку? Запись в дневнике, если она есть, останется.'),
    ).toBeTruthy();
  });

  it('в дневник уходят force и override', async () => {
    let body = '';
    const fetchImpl: RelayFetch = async (_url, init) => {
      body = init?.body ?? '';
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    };
    await postDiarySave('http://127.0.0.1:8765', 'abc', fetchImpl, {
      force: true,
      override: { quote: 'цитата', thought: 'мысль', answer: 'ответ' },
    });
    expect(JSON.parse(body)).toEqual({
      request_id: 'abc',
      force: true,
      override: { quote: 'цитата', thought: 'мысль', answer: 'ответ' },
    });
  });
});

describe('полноэкранный список', () => {
  it('фильтрует по тексту, книге, команде и дневнику и сортирует по дате', () => {
    const older = entry();
    const newer: MudrecEntry = {
      ...entry({ answerDiary: { state: 'written' } }),
      request: {
        ...entry().request,
        request_id: '22222222-2222-4222-8222-222222222222',
        command: 'Спор с автором',
        quote: 'другая цитата',
        created_at: '2026-12-05T10:00:00.000Z',
        book: { title: 'Другая', author: 'Кто-то' },
      },
    };
    const all = filterCards([older, newer], {
      text: '',
      book: '',
      command: '',
      diary: 'all',
      sort: 'newest',
    });
    expect(all.map((item) => item.request.request_id)).toEqual([
      newer.request.request_id,
      older.request.request_id,
    ]);
    expect(
      filterCards(all, { text: 'другая', book: '', command: '', diary: 'all', sort: 'newest' }),
    ).toHaveLength(1);
    expect(
      filterCards(all, { text: '', book: 'Письма', command: '', diary: 'all', sort: 'newest' }),
    ).toHaveLength(1);
    expect(
      filterCards(all, {
        text: '',
        book: '',
        command: 'Спор с автором',
        diary: 'written',
        sort: 'oldest',
      }),
    ).toHaveLength(1);
    expect(isDiaryWritten(older)).toBe(false);
    expect(stepIndex(0, 1, 2)).toBe(1);
    expect(readyMudrecViews().map((view) => view.id)).toEqual(['cards', 'synthesis']);
    expect(MUDREC_VIEWS.filter((view) => !view.ready).length).toBeGreaterThan(1);
  });
});
