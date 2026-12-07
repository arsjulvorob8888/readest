import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { RelayFetch } from '@/mudrec/client';
import { buildRequest } from '@/mudrec/payload';
import { enqueueAndSend } from '@/mudrec/queue';
import {
  farWeight,
  oppositeScore,
  pickPartner,
  quotesAreSame,
  suggestDailyPair,
  type SynthesisCandidate,
} from '@/mudrec/synthesisPick';
import { buildSynthesisPayload, synthesisBodyBytes } from '@/mudrec/synthesisPayload';
import { loadEntries, loadSynthesisCounts, saveEntries } from '@/mudrec/storage';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry, MudrecSelectionInput } from '@/mudrec/types';
import { MUDREC_VIEWS, readyMudrecViews } from '@/mudrec/views';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import { MudrecFullscreen } from '@/mudrec/ui/MudrecFullscreen';

afterEach(() => {
  cleanup();
  localStorage.clear();
  useMudrecStore.setState({
    entries: [],
    relayUrl: 'http://127.0.0.1:8765',
    hydrated: true,
    relayUnreachable: false,
  });
});

const keys = (value: object): string[] => Object.keys(value).sort();

const candidate = (
  patch: Partial<SynthesisCandidate> & Pick<SynthesisCandidate, 'id'>,
): SynthesisCandidate => ({
  quote: 'мысль о мере вещей',
  thought: '',
  answer: '',
  command: 'Разобрать и углубиться',
  tags: [],
  bookTitle: 'Книга',
  createdAt: '2024-01-01T00:00:00.000Z',
  synthesisCount: 0,
  ...patch,
});

const entry = (patch: {
  id: string;
  quote: string;
  thought?: string;
  answer?: string;
  command?: string;
  tags?: string[];
  title?: string;
  author?: string;
  createdAt?: string;
  page?: number | null;
  percent?: number | null;
}): MudrecEntry => ({
  request: {
    request_id: patch.id,
    command: patch.command ?? 'Разобрать и углубиться',
    quote: patch.quote,
    thought: patch.thought ?? '',
    tags: patch.tags ?? [],
    book: { title: patch.title ?? 'Алиса', author: patch.author ?? 'Кэрролл' },
    location: {
      cfi: 'epubcfi(/6/4)',
      chapter: 'Глава I',
      page: patch.page === undefined ? 3 : patch.page,
      percent: patch.percent === undefined ? 12.5 : patch.percent,
    },
    created_at: patch.createdAt ?? '2024-06-01T00:00:00.000Z',
    context: { before: 'лишнее' },
  },
  status: 'answered',
  delivery: 'sent',
  answer: patch.answer ?? 'ответ наставника',
});

describe('тело синтеза для реле', () => {
  it('собирает из двух карточек ровно разрешённые ключи', () => {
    const cardA = entry({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      quote: 'Человек есть мера всех вещей.',
      thought: 'про меру',
      answer: 'короткий ответ',
      title: 'Алиса',
      author: 'Кэрролл',
    });
    const cardB = entry({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      quote: 'Счастье есть смысл жизни.',
      thought: 'про смысл',
      answer: 'другой ответ',
      command: 'Спор с автором',
      title: 'Письма',
      author: 'Честерфилд',
      tags: ['смысл'],
    });

    const payload = buildSynthesisPayload({
      requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      createdAt: '2026-12-06T21:15:00.000Z',
      mode: 'near',
      cardA,
      cardB,
      own: 'обе меряют человека целью',
    });

    expect(keys(payload)).toEqual(
      [
        'book',
        'command',
        'created_at',
        'location',
        'quote',
        'request_id',
        'synthesis',
        'tags',
        'thought',
      ].sort(),
    );
    expect(payload.command).toBe('Синтез мыслей');
    expect(payload.request_id).toBe('cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    expect(payload.quote).toBe(cardA.request.quote);
    expect(payload.thought).toBe('обе меряют человека целью');
    expect(payload.tags).toEqual([]);
    expect(keys(payload.book)).toEqual(['author', 'title']);
    expect(payload.book).toEqual(cardA.request.book);
    expect(keys(payload.location)).toEqual(['cfi', 'chapter', 'page', 'percent']);
    expect(payload.location).toEqual(cardA.request.location);
    expect(payload.created_at).toBe('2026-12-06T21:15:00.000+00:00');
    expect(payload).not.toHaveProperty('context');
    expect(payload).not.toHaveProperty('source');
    expect(payload).not.toHaveProperty('origin');
    expect(payload).not.toHaveProperty('image');

    const synthesis = payload.synthesis;
    if (!synthesis) throw new Error('нет synthesis');
    expect(keys(synthesis)).toEqual(['a', 'b', 'mode', 'own']);
    expect(synthesis.mode).toBe('near');
    expect(synthesis.own).toBe('обе меряют человека целью');
    expect(synthesis.b).not.toBeNull();

    for (const side of [synthesis.a, synthesis.b]) {
      if (!side) throw new Error('нет стороны');
      expect(keys(side)).toEqual(['answer', 'book', 'location', 'quote', 'request_id', 'thought']);
      expect(keys(side.book ?? {})).toEqual(['author', 'title']);
      expect(keys(side.location ?? {})).toEqual(['cfi', 'chapter', 'page', 'percent']);
      expect(side).not.toHaveProperty('tags');
      expect(side).not.toHaveProperty('command');
      expect(side).not.toHaveProperty('context');
    }
    expect(synthesis.a.request_id).toBe(cardA.request.request_id);
    expect(synthesis.a.quote).toBe(cardA.request.quote);
    expect(synthesis.a.thought).toBe('про меру');
    expect(synthesis.a.answer).toBe('короткий ответ');
    expect(synthesis.a.book).toEqual({ title: 'Алиса', author: 'Кэрролл' });
    expect(synthesis.b?.request_id).toBe(cardB.request.request_id);
    expect(synthesis.b?.book).toEqual({ title: 'Письма', author: 'Честерфилд' });
    expect(synthesisBodyBytes(payload)).toBeLessThanOrEqual(64 * 1024);
  });

  it('режет поля по лимитам, опускает пустое и не кладёт b в продолжение', () => {
    const cardA = entry({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      quote: 'Я'.repeat(5000),
      thought: '',
      answer: 'О'.repeat(2500),
      page: null,
      percent: null,
    });
    const payload = buildSynthesisPayload({
      requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      createdAt: '2026-12-06T21:15:00.000Z',
      mode: 'continue',
      cardA,
      cardB: null,
      own: 'С'.repeat(9000),
    });
    expect(payload.quote).toHaveLength(4000);
    expect(payload.thought).toHaveLength(8000);
    expect(payload.synthesis?.own).toHaveLength(8000);
    expect(payload.synthesis?.a.quote).toHaveLength(4000);
    expect(payload.synthesis?.a.answer).toHaveLength(2000);
    expect(payload.synthesis?.a.thought).toBe('');
    expect(payload.synthesis?.a.location?.page).toBeUndefined();
    expect(payload.synthesis?.a.location?.percent).toBeUndefined();
    expect(payload.synthesis && 'b' in payload.synthesis).toBe(false);
    expect(keys(payload.synthesis ?? {})).toEqual(['a', 'mode', 'own']);
    expect(synthesisBodyBytes(payload)).toBeLessThanOrEqual(64 * 1024);
  });

  it('buildRequest для синтеза совпадает с тем же телом и не тащит context', () => {
    const cardA = entry({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', quote: 'Цитата А' });
    const cardB = entry({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', quote: 'Цитата Б' });
    const viaBuilder = buildSynthesisPayload({
      requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      createdAt: '2026-12-06T21:15:00.000Z',
      mode: 'far',
      cardA,
      cardB,
      own: 'связь',
    });
    const viaRequest = buildRequest(
      {
        command: 'synthesis',
        quote: 'игнорируется',
        thought: 'игнорируется',
        tags: ['лишний'],
        book: { title: 'Чужая', author: 'Никто' },
        location: { cfi: '', chapter: '', page: null, percent: null },
        context: { before: 'нет' },
        synthesis: { mode: 'far', cardA, cardB, own: 'связь' },
      },
      {
        now: () => new Date('2026-12-06T21:15:00.000Z'),
        requestId: () => 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      },
    );
    expect(viaRequest).toEqual(viaBuilder);
  });
});

describe('подбор пары', () => {
  const now = Date.parse('2026-12-06T00:00:00.000Z');
  const anchor = candidate({
    id: 'anchor',
    bookTitle: 'Алиса',
    tags: ['мера', 'человек'],
    quote: 'человек есть мера всех вещей',
    createdAt: '2026-01-01T00:00:00.000Z',
  });

  it('продолжение не ищет вторую карточку и пропускает удалённые', () => {
    const other = candidate({ id: 'other', bookTitle: 'Письма' });
    expect(pickPartner('continue', anchor, [anchor, other], () => 0, new Set(), now)).toBeNull();
    expect(
      pickPartner('far', anchor, [anchor, other], () => 0, new Set(['other']), now),
    ).toBeNull();
  });

  it('близкая берёт другую книгу с наибольшим пересечением', () => {
    const near = candidate({
      id: 'near',
      bookTitle: 'Письма',
      tags: ['мера'],
      quote: 'мера человека в письмах',
    });
    const far = candidate({
      id: 'far',
      bookTitle: 'Физика',
      tags: ['атом'],
      quote: 'атом и поле',
    });
    const same = candidate({
      id: 'same',
      bookTitle: 'Алиса',
      tags: ['мера', 'человек'],
      quote: 'человек есть мера всех вещей снова',
    });
    expect(
      pickPartner('near', anchor, [anchor, same, far, near], () => 0.99, new Set(), now)?.id,
    ).toBe('near');
    expect(pickPartner('near', anchor, [anchor, same], () => 0, new Set(), now)).toBeNull();
  });

  it('далёкая чаще берёт старую редкую карточку с малым пересечением', () => {
    const fresh = candidate({
      id: 'm-fresh',
      bookTitle: 'Физика',
      tags: ['мера', 'человек'],
      quote: 'человек есть мера всех вещей',
      createdAt: '2026-12-01T00:00:00.000Z',
      synthesisCount: 8,
    });
    const old = candidate({
      id: 'z-old',
      bookTitle: 'Садоводство',
      tags: ['грядка'],
      quote: 'полив и урожай',
      createdAt: '2016-01-01T00:00:00.000Z',
      synthesisCount: 0,
    });
    expect(farWeight(anchor, old, now)).toBeGreaterThan(farWeight(anchor, fresh, now));
    expect(pickPartner('far', anchor, [anchor, fresh, old], () => 0.99, new Set(), now)?.id).toBe(
      'z-old',
    );
  });

  it('противоположная предпочитает спор и слова контраста', () => {
    const plain = candidate({ id: 'plain', bookTitle: 'Физика', quote: 'атом и поле' });
    const debate = candidate({
      id: 'debate',
      bookTitle: 'Письма',
      command: 'Спор с автором',
      quote: 'здесь наоборот всё иначе',
    });
    expect(oppositeScore(anchor, debate)).toBeGreaterThan(oppositeScore(anchor, plain));
    expect(
      pickPartner('opposite', anchor, [anchor, plain, debate], () => 0, new Set(), now)?.id,
    ).toBe('debate');
  });

  it('синтез дня предлагает далёкую или противоположную пару', () => {
    const second = candidate({
      id: 'second',
      bookTitle: 'Садоводство',
      quote: 'полив и урожай',
      command: 'Стальной человек',
      createdAt: '2020-01-01T00:00:00.000Z',
    });
    const pair = suggestDailyPair([anchor, second], () => 0, new Set(), now);
    expect(pair?.anchor.id).toBe('anchor');
    expect(pair?.partner.id).toBe('second');
    expect(pair?.mode === 'far' || pair?.mode === 'opposite').toBe(true);
  });
});

describe('вид «Синтез»', () => {
  const cardA = entry({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    quote: 'Цитата альфы про меру',
    title: 'Алиса',
    createdAt: '2020-01-01T00:00:00.000Z',
  });
  const cardB = entry({
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    quote: 'Цитата беты про спор',
    title: 'Письма',
    command: 'Спор с автором',
    createdAt: '2021-01-01T00:00:00.000Z',
  });

  it('вкладка зарегистрирована и открывается с парой дня', () => {
    expect(readyMudrecViews().map((view) => view.id)).toEqual(['cards', 'synthesis']);
    expect(MUDREC_VIEWS.find((view) => view.id === 'synthesis')?.label).toBe('Синтез');
    useMudrecStore.setState({ entries: [cardA, cardB], hydrated: true });
    render(<MudrecFullscreen entries={[cardA, cardB]} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Синтез' }));
    expect(screen.getByRole('tab', { name: 'Синтез' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('mudrec-synthesis')).toBeTruthy();
    expect(screen.getByText('Цитата альфы про меру')).toBeTruthy();
    expect(screen.getByText('Цитата беты про спор')).toBeTruthy();
  });

  it('пустой текст сразу уходит, своя мысль не берётся с карточки B', async () => {
    const sent: MudrecSelectionInput[] = [];
    useMudrecStore.setState({ entries: [cardA, cardB], hydrated: true });
    render(
      <MudrecFullscreen
        entries={[cardA, cardB]}
        initialView='synthesis'
        initialAnchorId={cardA.request.request_id}
        onClose={() => {}}
        onSubmit={async (input) => {
          sent.push(input);
          return { ok: true };
        }}
      />,
    );
    expect(
      screen.getByPlaceholderText('Напиши свою третью мысль: что связывает A и B?'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Показать версию Мудреца' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.synthesis?.own).toBe('');
    expect(sent[0]?.synthesis?.cardB?.request.request_id).toBe(cardB.request.request_id);
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Что их связывает? Какая третья мысль рождается?' }),
      {
        target: { value: 'третья мысль' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Показать версию Мудреца' }));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.command).toBe('synthesis');
    expect(sent[1]?.synthesis?.own).toBe('третья мысль');
    expect(sent[1]?.synthesis?.mode === 'far' || sent[1]?.synthesis?.mode === 'opposite').toBe(
      true,
    );
    expect(sent[1]?.synthesis?.cardA.request.request_id).toBe(cardA.request.request_id);
    expect(sent[1]?.synthesis?.cardB?.request.request_id).toBe(cardB.request.request_id);
  });

  it('отправка пишет карточку и увеличивает локальный счётчик', async () => {
    const fetchImpl: RelayFetch = async () => ({
      ok: true,
      status: 202,
      json: async () => ({ mentor: 'sent' }),
    });
    const cardAInput = entry({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      quote: 'Цитата альфы',
    });
    const cardBInput = entry({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      quote: 'Цитата беты',
    });
    const result = await enqueueAndSend(
      {
        command: 'synthesis',
        quote: '',
        thought: 'третья мысль',
        tags: [],
        book: cardAInput.request.book,
        location: cardAInput.request.location,
        synthesis: {
          mode: 'opposite',
          cardA: cardAInput,
          cardB: cardBInput,
          own: 'третья мысль',
        },
      },
      {
        relayUrl: 'http://127.0.0.1:8765',
        entries: [cardAInput, cardBInput],
        fetchImpl,
        now: () => new Date('2026-12-06T21:15:00.000Z'),
        requestId: () => 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      },
    );
    const created = result.entries.find((item) => item.request.command === 'Синтез мыслей');
    expect(created?.request.synthesis?.a.request_id).toBe(cardAInput.request.request_id);
    expect(created?.request.synthesis?.b?.request_id).toBe(cardBInput.request.request_id);
    expect(created?.request.synthesis?.own).toBe('третья мысль');
    expect(loadSynthesisCounts()[cardAInput.request.request_id]).toBe(1);
    expect(loadSynthesisCounts()[cardBInput.request.request_id]).toBe(1);
    saveEntries(result.entries);
    const stored = loadEntries().find((item) => item.request.command === 'Синтез мыслей');
    expect(stored?.request.synthesis?.a.quote).toBe('Цитата альфы');
    expect(stored?.request.synthesis?.b?.quote).toBe('Цитата беты');
    expect(stored?.request.synthesis?.own).toBe('третья мысль');
    expect(stored?.request).not.toHaveProperty('context');
  });

  it('кнопка на карточке открывает синтез с этой карточкой как A', () => {
    const opens: string[] = [];
    render(<MudrecEntryList entries={[cardA]} onSynthesize={(id) => opens.push(id)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Синтез' }));
    expect(opens).toEqual([cardA.request.request_id]);
  });

  it('кнопка «Синтез с темой…» отдаёт эту карточку', () => {
    const opens: string[] = [];
    render(<MudrecEntryList entries={[cardA]} onSynthesizeTopic={(id) => opens.push(id)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Синтез с темой…' }));
    expect(opens).toEqual([cardA.request.request_id]);
  });
});

describe('одинаковые цитаты и тема', () => {
  it('не ставит в пару одну и ту же цитату', () => {
    expect(quotesAreSame('Человек есть мера…', 'человек есть мера...')).toBe(true);
    expect(quotesAreSame('Человек есть мера всех вещей', '  Человек, есть мера всех вещей. ')).toBe(
      true,
    );
    expect(
      quotesAreSame('короткая цитата про меру', 'Короткая цитата про меру и ещё одно предложение'),
    ).toBe(true);
    expect(quotesAreSame('ИИ', 'любовь и война')).toBe(false);
    const anchor = candidate({
      id: 'anchor',
      quote: 'Человек есть мера всех вещей',
      bookTitle: 'Письма',
    });
    const twin = candidate({
      id: 'twin',
      quote: 'человек есть мера всех вещей…',
      bookTitle: 'Письма',
      createdAt: '2010-01-01T00:00:00.000Z',
    });
    const other = candidate({
      id: 'other',
      quote: 'совсем другая мысль о саде',
      bookTitle: 'Сад',
    });
    const now = Date.parse('2026-12-06T00:00:00.000Z');
    expect(pickPartner('far', anchor, [anchor, twin], () => 0.99, new Set(), now)).toBeNull();
    expect(pickPartner('far', anchor, [anchor, twin, other], () => 0.99, new Set(), now)?.id).toBe(
      'other',
    );
    expect(suggestDailyPair([anchor, twin], () => 0, new Set(), now)).toBeNull();
  });

  it('одинаковая цитата не прячет b и не кладёт мысль B в own', () => {
    const cardA = entry({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      quote: 'Человек есть мера всех вещей.',
      thought: 'первая',
      answer: 'ответ A',
    });
    const cardB = entry({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      quote: 'человек есть мера всех вещей…',
      thought: 'Крокодил',
      answer: 'ответ B',
    });
    const payload = buildSynthesisPayload({
      requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      createdAt: '2026-12-06T21:15:00.000Z',
      mode: 'far',
      cardA,
      cardB,
      own: '',
    });
    expect(payload.thought).toBe('');
    expect(payload.synthesis?.own).toBeUndefined();
    expect(payload.synthesis?.topic).toBeUndefined();
    expect(payload.synthesis?.a.thought).toBe('первая');
    expect(payload.synthesis?.b?.thought).toBe('Крокодил');
    expect(payload.synthesis?.a.answer).toBe('ответ A');
    expect(payload.synthesis?.b?.answer).toBe('ответ B');
    expect(payload.synthesis?.b?.request_id).toBe(cardB.request.request_id);
    expect(keys(payload.synthesis?.a ?? {})).toEqual([
      'answer',
      'book',
      'location',
      'quote',
      'request_id',
      'thought',
    ]);
    expect(keys(payload.synthesis?.b ?? {})).toEqual([
      'answer',
      'book',
      'location',
      'quote',
      'request_id',
      'thought',
    ]);
  });

  it('тема уходит как b: null и строка не длиннее 200', () => {
    const cardA = entry({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      quote: 'Цитата',
      thought: 'мысль',
      answer: 'ответ',
    });
    const payload = buildSynthesisPayload({
      requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      createdAt: '2026-12-06T21:15:00.000Z',
      mode: 'near',
      cardA,
      cardB: null,
      own: 'своя',
      topic: 'И'.repeat(250),
    });
    expect(payload.synthesis?.b).toBeNull();
    expect(payload.synthesis?.topic).toHaveLength(200);
    expect(payload.synthesis?.own).toBe('своя');
    expect(payload.thought).toBe('своя');
    expect(payload.synthesis?.a.answer).toBe('ответ');
    expect(payload.synthesis?.a.thought).toBe('мысль');
    expect(keys(payload.synthesis ?? {})).toEqual(['a', 'b', 'mode', 'own', 'topic']);
    saveEntries([
      {
        request: payload,
        status: 'pending',
        delivery: 'sent',
      },
    ]);
    const stored = loadEntries()[0]?.request.synthesis;
    expect(stored?.b).toBeNull();
    expect(stored?.topic).toHaveLength(200);
  });

  it('в виде показывает отказ от одинаковой пары и шлёт тему', async () => {
    const same = 'Одна и та же цитата Честерфилда про меру.';
    const left = entry({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      quote: same,
      thought: 'первая',
      title: 'Письма',
    });
    const right = entry({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      quote: `${same}…`,
      thought: 'Крокодил',
      title: 'Письма к сыну',
    });
    const sent: MudrecSelectionInput[] = [];
    render(
      <MudrecFullscreen
        entries={[left, right]}
        initialView='synthesis'
        onClose={() => {}}
        onSubmit={async (input) => {
          sent.push(input);
          return { ok: true };
        }}
      />,
    );
    expect(screen.getByText('Нет пары с другой цитатой.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать самому' }));
    fireEvent.click(screen.getByRole('button', { name: /Письма к сыну/ }));
    expect(screen.getByText('Цитаты почти одинаковые. Можно отправить и так.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'С темой' }));
    fireEvent.click(screen.getByRole('button', { name: 'Показать версию Мудреца' }));
    expect(screen.getByRole('alert').textContent).toContain('Напишите тему');
    expect(sent).toHaveLength(0);
    fireEvent.change(screen.getByRole('textbox', { name: 'Тема или слово' }), {
      target: { value: 'любовь' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Показать версию Мудреца' }));
    expect(sent[0]?.synthesis?.topic).toBe('любовь');
    expect(sent[0]?.synthesis?.cardB).toBeNull();
    expect(sent[0]?.synthesis?.own).toBe('');
    expect(sent[0]?.synthesis?.cardA.request.thought).toBe('первая');
  });
});
