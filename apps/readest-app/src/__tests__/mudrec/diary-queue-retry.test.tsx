import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchAnswers, postDiarySave, type RelayFetch } from '@/mudrec/client';
import {
  DIARY_QUEUE_POLL_MS,
  DIARY_RATE_LIMIT_LABEL,
  DIARY_RATE_LIMIT_RETRY_MS,
  STATUS_LABEL,
} from '@/mudrec/messages';
import { buildRequest } from '@/mudrec/payload';
import { applyAnswers, hasMudrecWork, pendingSince } from '@/mudrec/queue';
import { DIARY_QUEUED_LABEL, DIARY_SAVE_UPDATE_RELAY } from '@/mudrec/relayResult';
import { loadEntries, saveEntries } from '@/mudrec/storage';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry } from '@/mudrec/types';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import MudrecPanel from '@/mudrec/ui/MudrecPanel';

const RELAY = 'http://127.0.0.1:8765';
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';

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

const entry = (patch: Partial<MudrecEntry> = {}, requestId = REQUEST_ID): MudrecEntry => ({
  request: buildRequest(
    {
      command: 'deepen',
      quote: 'Человек есть мера всех вещей.',
      thought: '',
      tags: [],
      book: { title: 'Алиса', author: 'Кэрролл' },
      location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 },
    },
    { now: () => new Date('2026-12-06T21:00:00.000Z'), requestId: () => requestId },
  ),
  status: 'answered',
  delivery: 'sent',
  answer: 'Короткий ответ наставника.',
  ...patch,
});

const diaryCommand = (patch: Partial<MudrecEntry> = {}, requestId = REQUEST_ID): MudrecEntry => {
  const base = entry({}, requestId);
  return {
    ...base,
    status: 'pending',
    answer: undefined,
    diaryWrite: { state: 'queued' },
    request: { ...base.request, command: 'В дневник' },
    ...patch,
  };
};

const jsonFetch =
  (body: unknown, status = 200): RelayFetch =>
  async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

describe('повтор POST /diary/save', () => {
  it('держит паузу опроса очереди между 10 и 15 секундами', () => {
    expect(DIARY_QUEUE_POLL_MS).toBeGreaterThanOrEqual(10_000);
    expect(DIARY_QUEUE_POLL_MS).toBeLessThanOrEqual(15_000);
  });

  it('queued сохраняет message, rate_limited и прочие ошибки показывают message', async () => {
    expect(
      await postDiarySave(
        RELAY,
        REQUEST_ID,
        jsonFetch({ diary: 'queued', message: 'дневник открыт в Word' }),
      ),
    ).toEqual({ state: 'queued', message: 'дневник открыт в Word' });
    expect(await postDiarySave(RELAY, REQUEST_ID, jsonFetch({ diary: 'queued' }))).toEqual({
      state: 'queued',
    });
    expect(
      await postDiarySave(
        RELAY,
        REQUEST_ID,
        jsonFetch({ diary: 'error', diary_error: 'rate_limited' }),
      ),
    ).toEqual({
      state: 'queued',
      message: DIARY_RATE_LIMIT_LABEL,
      retrySoon: true,
    });
    expect(
      await postDiarySave(
        RELAY,
        REQUEST_ID,
        jsonFetch({ diary: 'error', diary_error: 'rate_limited', message: 'Подождите минуту' }),
      ),
    ).toEqual({ state: 'queued', message: 'Подождите минуту', retrySoon: true });
    expect(
      await postDiarySave(RELAY, REQUEST_ID, jsonFetch({ message: 'Слишком часто' }, 429)),
    ).toEqual({ state: 'queued', message: 'Слишком часто', retrySoon: true });
    expect(await postDiarySave(RELAY, REQUEST_ID, jsonFetch({ error: 'no' }, 404))).toEqual({
      state: 'error',
      message: DIARY_SAVE_UPDATE_RELAY,
    });
  });

  it('кнопка повторяет тот же request_id без force и не ломается, если снова queued', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? '{}'));
      return {
        ok: true,
        status: 200,
        json: async () => ({ diary: 'queued', message: 'дневник открыт в Word' }),
      };
    });
    const card = entry({ answerDiary: { state: 'queued', message: 'дневник открыт в Word' } });
    useMudrecStore.setState({ entries: [card], relayUrl: RELAY, hydrated: true });
    await useMudrecStore.getState().saveToDiary(REQUEST_ID);
    await useMudrecStore.getState().saveToDiary(REQUEST_ID);
    expect(bodies).toEqual([{ request_id: REQUEST_ID }, { request_id: REQUEST_ID }]);
    expect(useMudrecStore.getState().entries[0]?.answerDiary).toEqual({
      state: 'queued',
      message: 'дневник открыт в Word',
    });
    expect(useMudrecStore.getState().entries[0]?.status).toBe('answered');
  });

  it('пока запрос идёт, второй вызов не шлёт ещё один POST', async () => {
    let started = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', async () => {
      started += 1;
      await gate;
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    });
    useMudrecStore.setState({
      entries: [entry({ answerDiary: { state: 'queued' } })],
      relayUrl: RELAY,
      hydrated: true,
    });
    const first = useMudrecStore.getState().saveToDiary(REQUEST_ID);
    const second = useMudrecStore.getState().saveToDiary(REQUEST_ID);
    expect(started).toBe(1);
    release();
    await first;
    await second;
    expect(started).toBe(1);
    expect(useMudrecStore.getState().entries[0]?.answerDiary).toEqual({ state: 'written' });
  });

  it('written ставит «записано в дневник», ошибка оставляет message', async () => {
    const card = entry({ answerDiary: { state: 'queued' } });
    useMudrecStore.setState({ entries: [card], relayUrl: RELAY, hydrated: true });
    vi.stubGlobal(
      'fetch',
      async () => ({ ok: true, status: 200, json: async () => ({ diary: 'written' }) }) as Response,
    );
    await useMudrecStore.getState().saveToDiary(REQUEST_ID);
    expect(useMudrecStore.getState().entries[0]?.answerDiary).toEqual({ state: 'written' });

    useMudrecStore.setState({ entries: [card] });
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        diary: 'error',
        message: 'Дневник не найден',
      }),
    }));
    await useMudrecStore.getState().saveToDiary(REQUEST_ID);
    expect(useMudrecStore.getState().entries[0]?.answerDiary).toEqual({
      state: 'error',
      message: 'Дневник не найден',
    });
  });

  it('у команды «В дневник» повтор обновляет плашку очереди, а не скрытое поле', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? '{}'));
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    });
    useMudrecStore.setState({
      entries: [diaryCommand()],
      relayUrl: RELAY,
      hydrated: true,
    });
    await useMudrecStore.getState().saveToDiary(REQUEST_ID);
    expect(bodies).toEqual([{ request_id: REQUEST_ID }]);
    expect(useMudrecStore.getState().entries[0]?.diaryWrite).toEqual({ state: 'written' });
    expect(useMudrecStore.getState().entries[0]?.status).toBe('diary');
    expect(useMudrecStore.getState().entries[0]?.answerDiary).toBeUndefined();
  });
});

describe('плашка очереди', () => {
  it('кнопка «Повторить сейчас» стоит рядом, с подсказкой, и не жмётся дважды', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const onSaveDiary = vi.fn(() => gate);
    render(
      <MudrecEntryList
        entries={[entry({ answerDiary: { state: 'queued', message: 'дневник открыт в Word' } })]}
        onSaveDiary={onSaveDiary}
      />,
    );
    expect(screen.getByText('В очереди: дневник открыт в Word')).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Повторить сейчас' });
    expect(button.getAttribute('title')).toBe('Отправить запись в дневник ещё раз');
    expect(button.className).toContain('mudrec-diary-btn');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onSaveDiary).toHaveBeenCalledTimes(1);
    expect(onSaveDiary).toHaveBeenCalledWith(REQUEST_ID);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('.mudrec-dot')).toBeTruthy();
    release();
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  });

  it('у команды «В дневник» кнопка стоит у плашки «В очереди: дневник открыт в Word»', () => {
    render(<MudrecEntryList entries={[diaryCommand()]} onSaveDiary={async () => {}} />);
    expect(screen.getByText(DIARY_QUEUED_LABEL)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Повторить сейчас' })).toBeTruthy();
    expect(screen.queryByTestId('mudrec-save-diary')).toBeNull();
  });

  it('после записи кнопки повтора нет, при ошибке виден message', () => {
    const { rerender } = render(
      <MudrecEntryList entries={[entry({ answerDiary: { state: 'written' } })]} />,
    );
    expect(screen.getByText(STATUS_LABEL.diary)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Повторить сейчас' })).toBeNull();

    rerender(
      <MudrecEntryList
        entries={[
          entry({
            answerDiary: {
              state: 'error',
              message: 'Слишком много записей подряд. Повторите сами позже.',
            },
          }),
        ]}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Повторить сейчас' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(
      'Слишком много записей подряд. Повторите сами позже.',
    );
  });
});

describe('опрос очереди тем же списком ответов', () => {
  it('items с полем diary переводят queued в written и не трогают карточку без поля', async () => {
    const queued = entry({ answerDiary: { state: 'queued' } });
    const command = diaryCommand({}, '22222222-2222-4222-8222-222222222222');
    const untouched = diaryCommand({}, '33333333-3333-4333-8333-333333333333');
    const answers = await fetchAnswers(
      RELAY,
      queued.request.created_at,
      jsonFetch({
        items: [
          {
            request_id: queued.request.request_id,
            status: 'answered',
            answer: 'Короткий ответ наставника.',
            diary: 'written',
          },
          {
            request_id: command.request.request_id,
            status: 'diary',
            diary: 'written',
          },
        ],
      }),
    );
    const next = applyAnswers([queued, command], answers);
    expect(next[0]?.answerDiary).toEqual({ state: 'written' });
    expect(next[0]?.status).toBe('answered');
    expect(next[1]?.diaryWrite).toEqual({ state: 'written' });
    expect(next[1]?.status).toBe('diary');

    const stale = await fetchAnswers(
      RELAY,
      untouched.request.created_at,
      jsonFetch({
        items: [
          {
            request_id: untouched.request.request_id,
            status: 'pending',
            answer: 'ещё нет',
          },
        ],
      }),
    );
    expect(applyAnswers([untouched], stale)[0]?.diaryWrite).toEqual({ state: 'queued' });
  });

  it('поздний status diary без поля diary не затирает ошибку записи', () => {
    const broken = diaryCommand({
      status: 'error',
      diaryWrite: { state: 'error', detail: 'Дневник не найден' },
    });
    const next = applyAnswers(
      [broken],
      [{ request_id: broken.request.request_id, status: 'diary', answer: 'Легло.' }],
    );
    expect(next[0]?.diaryWrite?.state).toBe('error');
    expect(next[0]?.status).toBe('error');
  });

  it('очередь с message в списке ответов остаётся в очереди с этим текстом', async () => {
    const queued = entry({ answerDiary: { state: 'queued' } });
    const answers = await fetchAnswers(
      RELAY,
      queued.request.created_at,
      jsonFetch({
        answers: [
          {
            request_id: queued.request.request_id,
            status: 'answered',
            answer: 'Короткий ответ наставника.',
            diary: 'queued',
            message: 'дневник открыт в Word',
          },
        ],
      }),
    );
    expect(applyAnswers([queued], answers)[0]?.answerDiary).toEqual({
      state: 'queued',
      message: 'дневник открыт в Word',
    });
  });

  it('пока панель открыта, сразу и раз в 12 секунд читает /status и не зовёт /diary/save', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? 'GET'} ${String(url)}`);
      return {
        ok: true,
        status: 200,
        json: async () => ({ diary: 'written' }),
      };
    });
    const scheduled: Array<{ ms: number; fn: TimerHandler }> = [];
    const cleared: unknown[] = [];
    vi.spyOn(window, 'setInterval').mockImplementation(((fn: TimerHandler, ms?: number) => {
      scheduled.push({ ms: ms ?? 0, fn });
      return scheduled.length;
    }) as typeof window.setInterval);
    vi.spyOn(window, 'clearInterval').mockImplementation(((id: unknown) => {
      cleared.push(id);
    }) as typeof window.clearInterval);

    useMudrecStore.setState({
      entries: [entry({ answerDiary: { state: 'queued' } })],
      relayUrl: RELAY,
      hydrated: true,
      relayUnreachable: false,
    });
    const view = render(<MudrecPanel />);
    const poll = scheduled.filter((timer) => timer.ms === DIARY_QUEUE_POLL_MS);
    expect(poll).toHaveLength(1);
    await waitFor(() =>
      expect(useMudrecStore.getState().entries[0]?.answerDiary).toEqual({ state: 'written' }),
    );
    expect(calls.some((call) => call.startsWith('GET ') && call.includes('/status'))).toBe(true);
    expect(calls.some((call) => call.includes(`id=${REQUEST_ID}`))).toBe(true);
    expect(calls.some((call) => call.includes('/diary/save'))).toBe(false);
    expect(screen.getByText(STATUS_LABEL.diary)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Повторить сейчас' })).toBeNull();

    view.unmount();
    expect(cleared.length).toBeGreaterThan(0);
  });

  it('обрыв опроса и ответ без diary не снимают плашку', async () => {
    const queued = entry({ answerDiary: { state: 'queued', message: 'дневник открыт в Word' } });
    useMudrecStore.setState({ entries: [queued], relayUrl: RELAY, hydrated: true });
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await useMudrecStore.getState().refreshDiaryQueue();
    expect(useMudrecStore.getState().entries[0]?.answerDiary).toEqual({
      state: 'queued',
      message: 'дневник открыт в Word',
    });

    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        items: [
          { request_id: REQUEST_ID, status: 'answered', answer: 'Короткий ответ наставника.' },
        ],
      }),
    }));
    await useMudrecStore.getState().refreshDiaryQueue();
    expect(useMudrecStore.getState().entries[0]?.answerDiary).toEqual({
      state: 'queued',
      message: 'дневник открыт в Word',
    });
  });

  it('опрос команды «В дневник» снимает плашку, когда /status прислал diary written', async () => {
    useMudrecStore.setState({ entries: [diaryCommand()], relayUrl: RELAY, hydrated: true });
    vi.stubGlobal('fetch', async (url: string) => {
      expect(String(url)).toContain('/status');
      return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
    });
    await useMudrecStore.getState().refreshDiaryQueue();
    expect(useMudrecStore.getState().entries[0]?.diaryWrite).toEqual({ state: 'written' });
    expect(useMudrecStore.getState().entries[0]?.status).toBe('diary');
    expect(useMudrecStore.getState().entries[0]?.answerDiary).toBeUndefined();
    expect(loadEntries()[0]?.status).toBe('diary');
    expect(loadEntries()[0]?.diaryWrite).toEqual({ state: 'written' });
  });

  it('сохранённая очередь после перезапуска с GET /status diary written теряет плашку', async () => {
    saveEntries([diaryCommand()]);
    useMudrecStore.setState({ entries: [], hydrated: false, relayUrl: RELAY });
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
      const href = String(url);
      if (href.includes('/status')) {
        expect(init?.method ?? 'GET').toBe('GET');
        expect(href).toContain(`id=${REQUEST_ID}`);
        return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
      }
      return { ok: true, status: 200, json: async () => ({ answers: [] }) };
    });
    render(<MudrecPanel />);
    await waitFor(() => expect(useMudrecStore.getState().entries[0]?.status).toBe('diary'));
    expect(useMudrecStore.getState().entries[0]?.diaryWrite).toEqual({ state: 'written' });
    expect(loadEntries()[0]?.status).toBe('diary');
    expect(loadEntries()[0]?.diaryWrite?.state).toBe('written');
    expect(screen.queryByText(DIARY_QUEUED_LABEL)).toBeNull();
    expect(screen.getByText(STATUS_LABEL.diary)).toBeTruthy();
  });

  it('карточка «В дневник» в очереди считается работой, ошибка — нет', () => {
    const queued = diaryCommand();
    expect(queued.diaryWrite?.state).toBe('queued');
    expect(hasMudrecWork([queued])).toBe(true);
    expect(pendingSince([queued])).toBe(queued.request.created_at);
    const failed = diaryCommand({
      status: 'error',
      diaryWrite: { state: 'error', detail: 'Дневник не найден' },
    });
    expect(hasMudrecWork([failed])).toBe(false);
    expect(pendingSince([failed])).toBeNull();
  });

  it('rate_limited не закрывает очередь и не рисует ошибку', async () => {
    const realTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (ms === DIARY_RATE_LIMIT_RETRY_MS) return 0 as unknown as ReturnType<typeof setTimeout>;
      return realTimeout(fn, ms, ...(args as []));
    }) as typeof window.setTimeout);
    useMudrecStore.setState({ entries: [diaryCommand()], relayUrl: RELAY, hydrated: true });
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ diary: 'error', diary_error: 'rate_limited' }),
    }));
    await useMudrecStore.getState().saveToDiary(REQUEST_ID);
    const card = useMudrecStore.getState().entries[0];
    expect(card?.diaryWrite?.state).toBe('queued');
    expect(card?.status).toBe('pending');
    expect(hasMudrecWork(useMudrecStore.getState().entries)).toBe(true);
    expect(card?.diaryWrite?.detail).toBe(DIARY_RATE_LIMIT_LABEL);
  });

  it('без очереди и после закрытия панели опрос не идёт', () => {
    const scheduled: number[] = [];
    vi.spyOn(window, 'setInterval').mockImplementation(((_fn: TimerHandler, ms?: number) => {
      scheduled.push(ms ?? 0);
      return 1;
    }) as typeof window.setInterval);
    useMudrecStore.setState({
      entries: [entry({ answerDiary: { state: 'written' } })],
      relayUrl: RELAY,
      hydrated: true,
    });
    const view = render(<MudrecPanel />);
    expect(scheduled.includes(DIARY_QUEUE_POLL_MS)).toBe(false);
    view.unmount();
  });
});
