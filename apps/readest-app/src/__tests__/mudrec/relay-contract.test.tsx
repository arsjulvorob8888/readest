import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchAnswers, type RelayFetch } from '@/mudrec/client';
import { MENTOR_SLOW_AFTER_MS, MENTOR_STATUS_POLL_MS, STATUS_LABEL } from '@/mudrec/messages';
import { buildRequest } from '@/mudrec/payload';
import {
  applyAnswers,
  enqueueAndSend,
  hasDiaryQueue,
  hasMudrecWork,
  pendingSince,
  pullDiaryStatus,
  pullMentorStatus,
} from '@/mudrec/queue';
import {
  DIARY_NOT_QUEUED_LABEL,
  MENTOR_ERROR_LABEL,
  MENTOR_QUEUED_TEXT,
  MENTOR_SLOW_TEXT,
} from '@/mudrec/relayResult';
import { loadEntries, saveEntries } from '@/mudrec/storage';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry, MudrecSelectionInput } from '@/mudrec/types';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import MudrecPanel from '@/mudrec/ui/MudrecPanel';

/**
 * Живой контракт релея 127.0.0.1:8765 на 2026-12-07.
 * GET /status отдаёт сырую русскую подпись status («ответ») и mentor=answered.
 * GET /answers кладёт в answers уже pending/answered/diary/error, а в items — сырую подпись.
 * updated_at у готового ответа остаётся временем, когда реле забрало команду.
 */

const RELAY = 'http://127.0.0.1:8765';
const DEEPEN_ID = 'b43be504-0d92-4c2b-9c0a-beaf3059565e';
const SYNTH_ID = 'bd780eb2-5098-4fa4-a4cd-3428c50eb526';
const DEEPEN_ANSWER = 'Разбор готов: любовь здесь — дело, а не настроение.';
const SYNTH_ANSWER = 'Синтез: любовь связывает две мысли в одну.';
const DEEPEN_UPDATED = '2026-12-07T19:48:33.164254+03:00';
const SYNTH_UPDATED = '2026-12-07T19:48:44.000000+03:00';
/** Позже updated_at, поэтому фильтр реле `updated_at > since` эти строки не отдаёт. */
const DEEPEN_CREATED = '2026-12-07T16:48:40.000Z';
const SYNTH_CREATED = '2026-12-07T16:48:50.000+00:00';
const SENT_AT = '2020-01-01T00:00:00.000Z';
const SLOW_NOW = Date.parse(SENT_AT) + MENTOR_SLOW_AFTER_MS;

interface LiveRow {
  request_id: string;
  command: string;
  answer: string;
  updated_at: string;
}

const LIVE_ROWS: LiveRow[] = [
  {
    request_id: DEEPEN_ID,
    command: 'Разобрать и углубиться',
    answer: DEEPEN_ANSWER,
    updated_at: DEEPEN_UPDATED,
  },
  {
    request_id: SYNTH_ID,
    command: 'Синтез мыслей',
    answer: SYNTH_ANSWER,
    updated_at: SYNTH_UPDATED,
  },
];

const statusBody = (row: LiveRow) => ({
  request_id: row.request_id,
  status: 'ответ',
  diary: 'none',
  updated_at: row.updated_at,
  answer: row.answer,
  mentor: 'answered',
});

const answerRow = (row: LiveRow) => ({
  request_id: row.request_id,
  status: 'answered',
  answer: row.answer,
  diary: 'none',
  updated_at: row.updated_at,
});

const itemRow = (row: LiveRow) => ({
  request_id: row.request_id,
  command: row.command,
  status: 'ответ',
  answer: row.answer,
  diary: 'none',
  updated_at: row.updated_at,
});

/** Как живое реле: /answers молчит, если updated_at не новее since. /status отдаёт ответ по id. */
const liveRelay: RelayFetch = async (url) => {
  const parsed = new URL(url);
  if (parsed.pathname.endsWith('/status')) {
    const row = LIVE_ROWS.find((item) => item.request_id === parsed.searchParams.get('id'));
    if (!row) return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
    return { ok: true, status: 200, json: async () => statusBody(row) };
  }
  if (parsed.pathname.endsWith('/answers')) {
    const since = Date.parse(parsed.searchParams.get('since') ?? '');
    const visible = LIVE_ROWS.filter((item) => Date.parse(item.updated_at) > since);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        answers: visible.map(answerRow),
        items: visible.map(itemRow),
      }),
    };
  }
  return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
};

const requestOf = (
  id: string,
  command: string,
  createdAt: string,
  synthesis?: MudrecEntry['request']['synthesis'],
): MudrecEntry['request'] => ({
  request_id: id,
  command,
  quote: 'Любовь',
  thought: '',
  tags: [],
  book: { title: 'Книга', author: 'Автор' },
  location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава', page: 1, percent: 1 },
  created_at: createdAt,
  ...(synthesis ? { synthesis } : {}),
});

const sentCard = (
  id: string,
  command: string,
  createdAt: string,
  synthesis?: MudrecEntry['request']['synthesis'],
): MudrecEntry => ({
  request: requestOf(id, command, createdAt, synthesis),
  status: 'pending',
  delivery: 'sent',
  accepted: true,
  mentor: { state: 'sent', sentAt: SENT_AT, relayDown: false },
});

const deepen = () => sentCard(DEEPEN_ID, 'Разобрать и углубиться', DEEPEN_CREATED);
const synth = () =>
  sentCard(SYNTH_ID, 'Синтез мыслей', SYNTH_CREATED, {
    mode: 'near',
    a: { request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', quote: 'Любовь' },
    b: null,
    topic: 'любовь',
  });

const jsonFetch =
  (body: unknown, status = 200): RelayFetch =>
  async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  useMudrecStore.setState({
    entries: [],
    relayUrl: RELAY,
    hydrated: false,
    relayUnreachable: false,
  });
});

describe('живой ответ релея не оставляет карточку в «долго думает»', () => {
  it('tick берёт ответ из /answers и для sent, и для queued_offline', async () => {
    const recent: MudrecEntry = {
      ...deepen(),
      mentor: {
        state: 'sent',
        sentAt: new Date(Date.now() - 60_000).toISOString(),
        relayDown: false,
      },
    };
    const offline: MudrecEntry = {
      ...synth(),
      mentor: { state: 'queued_offline', checkedAt: 0, relayDown: false },
    };
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const href = String(url);
      calls.push(href);
      const parsed = new URL(href);
      if (parsed.pathname.endsWith('/status')) {
        const id = parsed.searchParams.get('id');
        return {
          ok: true,
          status: 200,
          json: async () =>
            id === SYNTH_ID
              ? { mentor: 'queued_offline', diary: 'none' }
              : { mentor: 'sent', diary: 'none' },
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          answers: [answerRow(LIVE_ROWS[0]!), answerRow(LIVE_ROWS[1]!)],
          items: [itemRow(LIVE_ROWS[0]!), itemRow(LIVE_ROWS[1]!)],
        }),
      };
    });
    useMudrecStore.setState({ entries: [recent, offline], relayUrl: RELAY, hydrated: true });
    await useMudrecStore.getState().tick();
    const next = useMudrecStore.getState().entries;
    expect(next.find((entry) => entry.request.request_id === DEEPEN_ID)).toMatchObject({
      status: 'answered',
      answer: DEEPEN_ANSWER,
    });
    expect(next.find((entry) => entry.request.request_id === SYNTH_ID)).toMatchObject({
      status: 'answered',
      answer: SYNTH_ANSWER,
    });
    expect(calls.some((url) => url.includes('/status') && url.includes(DEEPEN_ID))).toBe(false);
    expect(calls.some((url) => url.includes('/answers'))).toBe(true);
  });

  it('две сохранённые карточки sent показывают ответ и живую кнопку «В дневник»', async () => {
    const cards = [deepen(), synth()];
    render(<MudrecEntryList entries={cards} now={SLOW_NOW} />);
    expect(screen.getAllByText(MENTOR_SLOW_TEXT)).toHaveLength(2);
    expect(screen.queryByText(MENTOR_QUEUED_TEXT, { exact: false })).toBeNull();
    for (const button of screen.getAllByTestId('mudrec-save-diary')) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    cleanup();

    useMudrecStore.setState({ entries: cards, relayUrl: RELAY, hydrated: true });
    vi.stubGlobal('fetch', liveRelay);
    await useMudrecStore.getState().tick();

    const next = useMudrecStore.getState().entries;
    expect(next.find((entry) => entry.request.request_id === DEEPEN_ID)).toMatchObject({
      status: 'answered',
      answer: DEEPEN_ANSWER,
      mentor: { state: 'answered' },
    });
    expect(next.find((entry) => entry.request.request_id === SYNTH_ID)).toMatchObject({
      status: 'answered',
      answer: SYNTH_ANSWER,
      mentor: { state: 'answered' },
    });
    expect(next.every((entry) => entry.answerDiary === undefined)).toBe(true);
    expect(hasMudrecWork(next)).toBe(false);

    render(<MudrecEntryList entries={next} now={SLOW_NOW} />);
    expect(screen.getByText(DEEPEN_ANSWER)).toBeTruthy();
    expect(screen.getByText(SYNTH_ANSWER)).toBeTruthy();
    expect(screen.queryByText(MENTOR_SLOW_TEXT)).toBeNull();
    const buttons = screen.getAllByTestId('mudrec-save-diary');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it('после перезапуска панель сама забирает ответ с GET /status', async () => {
    saveEntries([deepen(), synth()]);
    useMudrecStore.setState({ entries: [], hydrated: false, relayUrl: RELAY });
    vi.stubGlobal('fetch', liveRelay);
    render(<MudrecPanel />);
    expect(await screen.findByText(DEEPEN_ANSWER)).toBeTruthy();
    expect(screen.getByText(SYNTH_ANSWER)).toBeTruthy();
    expect(screen.getByText('Тема · любовь')).toBeTruthy();
    expect(screen.queryByText(MENTOR_SLOW_TEXT)).toBeNull();
    for (const button of screen.getAllByTestId('mudrec-save-diary')) {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }
    expect(loadEntries().map((entry) => entry.status)).toEqual(['answered', 'answered']);
  });

  it('queued_offline тоже забирает тот же ответ, а не остаётся в очереди', async () => {
    const offline: MudrecEntry = {
      ...deepen(),
      mentor: { state: 'queued_offline', checkedAt: 0, relayDown: false },
    };
    useMudrecStore.setState({ entries: [offline], relayUrl: RELAY, hydrated: true });
    vi.stubGlobal('fetch', liveRelay);
    await useMudrecStore.getState().tick();
    expect(useMudrecStore.getState().entries[0]).toMatchObject({
      status: 'answered',
      answer: DEEPEN_ANSWER,
      mentor: { state: 'answered' },
    });
  });

  it('сырой status «ответ» без поля mentor всё равно становится ответом', async () => {
    const card = deepen();
    const next = await pullMentorStatus(
      [card],
      RELAY,
      jsonFetch({
        request_id: DEEPEN_ID,
        status: 'ответ',
        diary: 'none',
        updated_at: DEEPEN_UPDATED,
        answer: DEEPEN_ANSWER,
      }),
      Date.parse(SENT_AT) + MENTOR_SLOW_AFTER_MS,
    );
    expect(next[0]).toMatchObject({
      status: 'answered',
      answer: DEEPEN_ANSWER,
      mentor: { state: 'answered' },
    });
    expect(next[0]?.mentor?.state).not.toBe('queued_offline');
  });

  it('медленный пустой опрос не затирает ответ, который уже показан', async () => {
    const card = deepen();
    useMudrecStore.setState({ entries: [card], relayUrl: RELAY, hydrated: true });
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let statusN = 0;
    let answerN = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      const href = String(url);
      if (href.includes('/status')) {
        statusN += 1;
        const mine = statusN;
        if (mine === 1) await hold;
        return {
          ok: true,
          status: 200,
          json: async () =>
            mine === 1
              ? { mentor: 'sent', status: 'ждёт ответа', diary: 'none' }
              : statusBody(LIVE_ROWS[0]!),
        };
      }
      answerN += 1;
      const mine = answerN;
      if (statusN === 0 && mine === 1) await hold;
      const body =
        mine === 1
          ? { answers: [], items: [] }
          : { answers: [answerRow(LIVE_ROWS[0]!)], items: [itemRow(LIVE_ROWS[0]!)] };
      return { ok: true, status: 200, json: async () => body };
    });

    const first = useMudrecStore.getState().tick();
    await waitFor(() => expect(statusN + answerN).toBeGreaterThan(0));
    const second = useMudrecStore.getState().tick();
    await second;
    expect(useMudrecStore.getState().entries[0]?.answer).toBe(DEEPEN_ANSWER);
    release();
    await first;
    expect(useMudrecStore.getState().entries[0]).toMatchObject({
      status: 'answered',
      answer: DEEPEN_ANSWER,
    });
  });
});

describe('сырые подписи status', () => {
  const read = (status: string, answer = '') =>
    fetchAnswers(
      RELAY,
      '2026-12-07T16:00:00.000Z',
      jsonFetch({
        items: [
          {
            request_id: DEEPEN_ID,
            status,
            ...(answer ? { answer } : {}),
            updated_at: DEEPEN_UPDATED,
          },
        ],
      }),
    );

  it('принимает подписи релея и английские значения', async () => {
    expect(await read('ответ', DEEPEN_ANSWER)).toEqual([
      { request_id: DEEPEN_ID, status: 'answered', answer: DEEPEN_ANSWER },
    ]);
    expect(await read('ответ получен', DEEPEN_ANSWER)).toEqual([
      { request_id: DEEPEN_ID, status: 'answered', answer: DEEPEN_ANSWER },
    ]);
    expect(await read('жду ответ')).toEqual([{ request_id: DEEPEN_ID, status: 'pending' }]);
    expect(await read('ждёт ответа')).toEqual([{ request_id: DEEPEN_ID, status: 'pending' }]);
    expect(await read('записано в дневник', 'Легло.')).toEqual([
      { request_id: DEEPEN_ID, status: 'diary', answer: 'Легло.' },
    ]);
    expect(await read('ошибка', 'Сбой.')).toEqual([
      { request_id: DEEPEN_ID, status: 'error', error: 'Сбой.' },
    ]);
    expect(await read('answered', DEEPEN_ANSWER)).toEqual([
      { request_id: DEEPEN_ID, status: 'answered', answer: DEEPEN_ANSWER },
    ]);
  });

  it('неизвестная подпись остаётся error и не теряется', async () => {
    expect(await read('принято', 'черновик')).toEqual([
      { request_id: DEEPEN_ID, status: 'error', error: 'черновик' },
    ]);
  });

  it('конверт answers главнее items, даже если в items сырое «ответ»', async () => {
    const row = LIVE_ROWS[0]!;
    const answers = await fetchAnswers(
      RELAY,
      '2026-12-07T16:00:00.000Z',
      jsonFetch({ answers: [answerRow(row)], items: [itemRow(row)] }),
    );
    expect(answers).toEqual([
      {
        request_id: DEEPEN_ID,
        status: 'answered',
        answer: DEEPEN_ANSWER,
        diary: 'none',
      },
    ]);
  });

  it('«ответ» в одном items снимает queued_offline и sent', async () => {
    const body = {
      items: [itemRow(LIVE_ROWS[0]!)],
    };
    const answers = await fetchAnswers(RELAY, DEEPEN_CREATED, jsonFetch(body));
    const offline: MudrecEntry = {
      ...deepen(),
      mentor: { state: 'queued_offline', checkedAt: 0 },
    };
    expect(applyAnswers([offline, deepen()], answers).map((entry) => entry.status)).toEqual([
      'answered',
      'answered',
    ]);
  });
});

describe('опрос не бросает незаконченную карточку', () => {
  const callsOf = async (entry: MudrecEntry, now: number) => {
    const calls: string[] = [];
    await pullMentorStatus(
      [entry],
      RELAY,
      async (url) => {
        calls.push(url);
        return {
          ok: true,
          status: 200,
          json: async () => ({ mentor: 'sent', status: 'ждёт ответа' }),
        };
      },
      now,
    );
    return calls;
  };

  it('sent, queued_offline и relay_down спрашивают /status, финал — нет', async () => {
    const now = Date.parse('2026-12-07T18:00:00.000Z');
    const waiting = [
      deepen(),
      { ...deepen(), mentor: { state: 'queued_offline' as const, checkedAt: 0 } },
    ];
    for (const entry of waiting) {
      expect(hasMudrecWork([entry])).toBe(true);
      expect(pendingSince([entry])).toBe(entry.request.created_at);
      const calls = await callsOf(entry, now);
      expect(calls.some((url) => url.includes('/status') && url.includes(DEEPEN_ID))).toBe(true);
    }

    const done: MudrecEntry[] = [
      { ...deepen(), status: 'answered', answer: DEEPEN_ANSWER, mentor: { state: 'answered' } },
      { ...deepen(), status: 'error', error: 'ключ', mentor: { state: 'auth_error' } },
      { ...deepen(), status: 'error', error: 'сбой' },
    ];
    for (const entry of done) {
      expect(hasMudrecWork([entry])).toBe(false);
      expect(pendingSince([entry])).toBeNull();
      expect(await callsOf(entry, now)).toEqual([]);
    }

    const young: MudrecEntry = {
      ...deepen(),
      mentor: { state: 'sent', sentAt: new Date(now - 60_000).toISOString() },
    };
    expect(hasMudrecWork([young])).toBe(true);
    expect(await callsOf(young, now)).toEqual([]);
  });

  it('пока sent без текста, /status повторяется не чаще чем раз в 30 секунд', async () => {
    const start = Date.parse('2026-12-07T18:00:00.000Z');
    let calls = 0;
    const fetchImpl: RelayFetch = async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ mentor: 'sent', status: 'ждёт ответа', diary: 'none' }),
      };
    };
    const first = await pullMentorStatus([deepen()], RELAY, fetchImpl, start);
    expect(calls).toBe(1);
    expect(first[0]?.status).toBe('pending');
    expect(first[0]?.mentor?.state).toBe('sent');
    await pullMentorStatus(first, RELAY, fetchImpl, start + MENTOR_STATUS_POLL_MS - 1);
    expect(calls).toBe(1);
    await pullMentorStatus(first, RELAY, fetchImpl, start + MENTOR_STATUS_POLL_MS);
    expect(calls).toBe(2);
  });

  it('неизвестная подпись на /status не закрывает ожидание ошибкой', async () => {
    const next = await pullMentorStatus(
      [deepen()],
      RELAY,
      jsonFetch({ status: 'в работе', mentor: 'sent' }),
      Date.parse(SENT_AT) + MENTOR_SLOW_AFTER_MS,
    );
    expect(next[0]?.status).toBe('pending');
    expect(next[0]?.mentor?.state).toBe('sent');
    expect(hasMudrecWork(next)).toBe(true);
  });

  it('ошибка самой команды «В дневник» по-прежнему конечная', () => {
    const failed: MudrecEntry = {
      ...deepen(),
      status: 'error',
      request: { ...deepen().request, command: 'В дневник' },
      diaryWrite: { state: 'error', detail: 'Дневник не найден' },
    };
    expect(hasMudrecWork([failed])).toBe(false);
    expect(pendingSince([failed])).toBeNull();
    const next = applyAnswers(
      [failed],
      [{ request_id: DEEPEN_ID, status: 'diary', answer: 'Легло.' }],
    );
    expect(next[0]?.status).toBe('error');
    expect(next[0]?.diaryWrite?.state).toBe('error');
  });

  it('очередь дневника опрашивается своим GET /status и не считается чужим mentor', async () => {
    const queued: MudrecEntry = {
      ...deepen(),
      request: { ...deepen().request, command: 'В дневник' },
      diaryWrite: { state: 'queued' },
    };
    expect(hasDiaryQueue([queued])).toBe(true);
    expect(hasMudrecWork([queued])).toBe(true);
    expect(await callsOf(queued, Date.parse(SENT_AT))).toEqual([]);
  });
});

describe('кнопка «В дневник»', () => {
  const buttonOf = (entry: MudrecEntry) => {
    const view = render(<MudrecEntryList entries={[entry]} now={SLOW_NOW} />);
    const button = screen.queryByTestId('mudrec-save-diary') as HTMLButtonElement | null;
    const state = button ? (button.disabled ? 'disabled' : 'enabled') : 'hidden';
    view.unmount();
    return state;
  };

  const base = deepen();

  it.each([
    ['pending без текста', { ...base }, 'disabled'],
    [
      'sent дольше 10 минут',
      { ...base, mentor: { state: 'sent' as const, sentAt: SENT_AT } },
      'disabled',
    ],
    [
      'queued_offline',
      { ...base, mentor: { state: 'queued_offline' as const, checkedAt: 0 } },
      'disabled',
    ],
    [
      'relay_down',
      { ...base, mentor: { state: 'relay_down' as const, relayDown: true } },
      'disabled',
    ],
    [
      'ответ с текстом',
      {
        ...base,
        status: 'answered' as const,
        answer: DEEPEN_ANSWER,
        mentor: { state: 'answered' as const },
      },
      'enabled',
    ],
    [
      'answered без текста',
      { ...base, status: 'answered' as const, mentor: { state: 'answered' as const } },
      'disabled',
    ],
    [
      'ошибка без текста',
      {
        ...base,
        status: 'error' as const,
        error: 'сбой',
        mentor: { state: 'auth_error' as const },
      },
      'disabled',
    ],
    [
      'ошибка записи, ответ уже есть',
      {
        ...base,
        status: 'answered' as const,
        answer: DEEPEN_ANSWER,
        answerDiary: { state: 'error' as const, message: 'нет файла' },
      },
      'enabled',
    ],
    [
      'уже записан',
      {
        ...base,
        status: 'answered' as const,
        answer: DEEPEN_ANSWER,
        answerDiary: { state: 'written' as const },
      },
      'hidden',
    ],
    [
      'в очереди в дневник',
      {
        ...base,
        status: 'answered' as const,
        answer: DEEPEN_ANSWER,
        answerDiary: { state: 'queued' as const },
      },
      'hidden',
    ],
    [
      'команда «В дневник»',
      {
        ...base,
        status: 'diary' as const,
        request: { ...base.request, command: 'В дневник' },
        diaryWrite: { state: 'written' as const },
      },
      'hidden',
    ],
  ] as const)('%s → %s', (_name, entry, expected) => {
    expect(buttonOf(entry)).toBe(expected);
  });

  it('у ожидающей карточки подпись — «долго думает», не «жду ответ…»', () => {
    render(<MudrecEntryList entries={[deepen()]} now={SLOW_NOW} />);
    expect(screen.getByText(MENTOR_SLOW_TEXT)).toBeTruthy();
    expect(screen.queryByText(STATUS_LABEL.pending)).toBeNull();
  });
});

const selection = (): MudrecSelectionInput => ({
  command: 'deepen',
  quote: 'Любовь',
  thought: '',
  tags: [],
  book: { title: 'Книга', author: 'Автор' },
  location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава', page: 1, percent: 1 },
});

describe('повтор POST и ошибка Мудреца', () => {
  it('mentor=answered без текста не становится sent, а дочитывает GET /status', async () => {
    const calls: string[] = [];
    const fetchImpl: RelayFetch = async (url, init) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if ((init?.method ?? 'GET') === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'ответ', mentor: 'answered' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ответ',
          mentor: 'answered',
          answer: DEEPEN_ANSWER,
          diary: 'none',
        }),
      };
    };
    const result = await enqueueAndSend(selection(), {
      relayUrl: RELAY,
      entries: [],
      fetchImpl,
      now: () => new Date(SENT_AT),
      requestId: () => DEEPEN_ID,
    });
    expect(result.entries[0]).toMatchObject({
      status: 'answered',
      answer: DEEPEN_ANSWER,
      mentor: { state: 'answered' },
    });
    expect(result.entries[0]?.mentor?.state).not.toBe('sent');
    expect(calls.some((call) => call.startsWith('GET ') && call.includes('/status'))).toBe(true);
    expect(
      buildRequest(selection(), { now: () => new Date(SENT_AT), requestId: () => DEEPEN_ID })
        .command,
    ).toBe('Разобрать и углубиться');
  });

  it('mentor=error показывает ошибку, кнопку «Повторить» и снова ставит вопрос в очередь', () => {
    const card: MudrecEntry = {
      ...deepen(),
      status: 'error',
      error: 'Вебхук не дошёл',
      accepted: true,
      mentor: { state: 'error', message: 'Вебхук не дошёл', relayDown: false },
    };
    saveEntries([card]);
    expect(loadEntries()[0]?.mentor?.state).toBe('error');
    render(<MudrecEntryList entries={[card]} onRetryMentor={() => {}} />);
    expect(screen.getByRole('alert').textContent).toBe('Вебхук не дошёл');
    expect(screen.queryByText(MENTOR_SLOW_TEXT)).toBeNull();
    expect(screen.getByTestId('mudrec-retry-mentor').textContent).toBe('Повторить');
    cleanup();

    useMudrecStore.setState({ entries: [card], relayUrl: RELAY, hydrated: true });
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ mentor: 'sent' }),
    }));
    useMudrecStore.getState().retryMentor(DEEPEN_ID);
    expect(useMudrecStore.getState().entries[0]).toMatchObject({
      status: 'pending',
      delivery: 'queued',
    });
    expect(useMudrecStore.getState().entries[0]?.accepted).toBeUndefined();
    expect(useMudrecStore.getState().entries[0]?.mentor).toBeUndefined();
    expect(hasMudrecWork(useMudrecStore.getState().entries)).toBe(true);
  });

  it('POST с mentor=error не оставляет карточку в вечном ожидании', async () => {
    const result = await enqueueAndSend(selection(), {
      relayUrl: RELAY,
      entries: [],
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ mentor: 'error', message: 'Вебхук не дошёл' }),
      }),
      now: () => new Date(SENT_AT),
      requestId: () => DEEPEN_ID,
    });
    expect(result.entries[0]).toMatchObject({
      status: 'error',
      error: 'Вебхук не дошёл',
      mentor: { state: 'error' },
    });
    expect(result.message).toBe('Вебхук не дошёл');
    expect(hasMudrecWork(result.entries)).toBe(false);
    render(<MudrecEntryList entries={result.entries} />);
    expect(screen.getByText('Вебхук не дошёл')).toBeTruthy();
    expect(screen.getByTestId('mudrec-retry-mentor')).toBeTruthy();
    expect(screen.queryByText(MENTOR_ERROR_LABEL)).toBeNull();
  });
});

describe('ложная очередь дневника', () => {
  const queuedAnswer = (): MudrecEntry => ({
    ...deepen(),
    status: 'answered',
    answer: DEEPEN_ANSWER,
    answerDiary: { state: 'queued', message: 'дневник открыт' },
  });
  const queuedCommand = (): MudrecEntry => ({
    ...deepen(),
    status: 'pending',
    request: { ...deepen().request, command: 'В дневник' },
    diaryWrite: { state: 'queued', detail: 'дневник открыт в Word' },
  });

  it('diary none снимает очередь и у ответа, и у команды', async () => {
    const answers = await pullDiaryStatus(
      [queuedAnswer()],
      RELAY,
      jsonFetch({ diary: 'none', status: 'ответ' }),
    );
    expect(answers.entries[0]?.answerDiary).toBeUndefined();
    expect(answers.entries[0]?.status).toBe('answered');

    const command = await pullDiaryStatus(
      [queuedCommand()],
      RELAY,
      jsonFetch({ diary: 'none', status: 'жду ответ' }),
    );
    expect(command.entries[0]?.diaryWrite).toEqual({
      state: 'error',
      detail: DIARY_NOT_QUEUED_LABEL,
    });
    expect(command.entries[0]?.status).toBe('error');
    expect(hasDiaryQueue(command.entries)).toBe(false);
  });

  it('404 снимает очередь, rate_limited её оставляет', async () => {
    const missing = await pullDiaryStatus([queuedCommand()], RELAY, async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: 'unknown' }),
    }));
    expect(missing.entries[0]?.diaryWrite?.state).toBe('error');
    expect(missing.entries[0]?.diaryWrite?.detail).toBe(DIARY_NOT_QUEUED_LABEL);
    expect(hasDiaryQueue(missing.entries)).toBe(false);

    const limited = await pullDiaryStatus(
      [queuedAnswer()],
      RELAY,
      jsonFetch({ diary: 'error', diary_error: 'rate_limited', message: 'Слишком часто' }),
    );
    expect(limited.entries[0]?.answerDiary?.state).toBe('queued');
    expect(limited.retrySoon).toBe(true);
  });
});
