import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { postDiarySave, type RelayFetch } from '@/mudrec/client';
import { buildRequest } from '@/mudrec/payload';
import { applyAnswers, pullMentorStatus } from '@/mudrec/queue';
import {
  ANSWER_DIARY_QUEUED_LABEL,
  DIARY_SAVE_UPDATE_RELAY,
  MENTOR_RELAY_DOWN_LABEL,
} from '@/mudrec/relayResult';
import { loadEntries, saveEntries } from '@/mudrec/storage';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry } from '@/mudrec/types';
import MudrecComposer from '@/mudrec/ui/MudrecComposer';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import { STATUS_LABEL } from '@/mudrec/messages';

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

const fixedNow = () => new Date('2026-12-04T20:00:00.000Z');
const fixedId = () => '11111111-1111-4111-8111-111111111111';

const card = (
  command: 'deepen' | 'diary' | 'about_me',
  patch: Partial<MudrecEntry> = {},
): MudrecEntry => ({
  request: buildRequest(
    {
      command,
      quote: 'Человек есть мера всех вещей.',
      thought: '',
      tags: [],
      book: { title: 'Алиса', author: 'Кэрролл' },
      location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 },
    },
    { now: fixedNow, requestId: fixedId },
  ),
  status: 'answered',
  delivery: 'sent',
  answer: 'Короткий ответ наставника.',
  ...patch,
});

const jsonFetch =
  (body: unknown, status = 200): RelayFetch =>
  async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

describe('запись ответа в дневник только по кнопке', () => {
  it('статус diary у чужой карточки не рисует бейдж, пока кнопку не нажали', () => {
    const entry = card('deepen', { status: 'pending', answer: undefined });
    const next = applyAnswers(
      [entry],
      [
        {
          request_id: entry.request.request_id,
          status: 'diary',
          answer: 'Разбор лёг сам.',
          diary: 'none',
        },
      ],
    );
    expect(next[0]?.status).toBe('answered');
    expect(next[0]?.answerDiary).toBeUndefined();
    render(<MudrecEntryList entries={next} />);
    expect(screen.queryByText(STATUS_LABEL.diary)).toBeNull();
    expect(screen.getByTestId('mudrec-save-diary')).toBeTruthy();
    expect((screen.getByTestId('mudrec-save-diary') as HTMLButtonElement).disabled).toBe(false);
  });

  it('пока ответа нет, кнопка неактивна', () => {
    render(
      <MudrecEntryList entries={[card('about_me', { status: 'pending', answer: undefined })]} />,
    );
    expect((screen.getByTestId('mudrec-save-diary') as HTMLButtonElement).disabled).toBe(true);
  });

  it('команда «В дневник» сразу показывает запись и без кнопки', () => {
    render(
      <MudrecEntryList
        entries={[card('diary', { status: 'diary', diaryWrite: { state: 'written' } })]}
      />,
    );
    expect(screen.getByText(STATUS_LABEL.diary)).toBeTruthy();
    expect(screen.queryByTestId('mudrec-save-diary')).toBeNull();
  });

  it('POST /diary/save ставит бейдж по ответу и оставляет кнопку при ошибке', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl: RelayFetch = async (url, init) => {
      calls.push({ url, body: init?.body ?? '' });
      const asked = JSON.parse(init?.body ?? '{}') as { request_id: string };
      if (asked.request_id === 'queued') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ request_id: asked.request_id, diary: 'queued' }),
        };
      }
      if (asked.request_id === 'missing') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            request_id: asked.request_id,
            diary: 'error',
            diary_error: 'not_found',
            message: 'Дневник не найден',
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ request_id: asked.request_id, diary: 'written' }),
      };
    };
    expect(await postDiarySave('http://127.0.0.1:8765', fixedId(), fetchImpl)).toEqual({
      state: 'written',
    });
    expect(calls[0]?.url).toBe('http://127.0.0.1:8765/diary/save');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({ request_id: fixedId() });
    expect(await postDiarySave('http://127.0.0.1:8765', 'queued', fetchImpl)).toEqual({
      state: 'queued',
    });
    expect(await postDiarySave('http://127.0.0.1:8765', 'missing', fetchImpl)).toEqual({
      state: 'error',
      message: 'Дневник не найден',
    });
    expect(
      await postDiarySave('http://127.0.0.1:8765', fixedId(), jsonFetch({ error: 'no' }, 404)),
    ).toEqual({
      state: 'error',
      message: DIARY_SAVE_UPDATE_RELAY,
    });
    expect(
      await postDiarySave('http://127.0.0.1:8765', fixedId(), () =>
        Promise.reject(new TypeError('fail')),
      ),
    ).toEqual({ state: 'error', message: MENTOR_RELAY_DOWN_LABEL });
  });

  it('нажатие заменяет кнопку бейджем, ошибка оставляет кнопку и message', async () => {
    const entry = card('deepen');
    const onSaveDiary = vi.fn(async () => {
      entry.answerDiary = { state: 'written' };
    });
    const { rerender } = render(<MudrecEntryList entries={[entry]} onSaveDiary={onSaveDiary} />);
    fireEvent.click(screen.getByTestId('mudrec-save-diary'));
    await waitFor(() => expect(onSaveDiary).toHaveBeenCalledWith(entry.request.request_id));

    rerender(<MudrecEntryList entries={[{ ...entry, answerDiary: { state: 'written' } }]} />);
    expect(screen.getByText(STATUS_LABEL.diary)).toBeTruthy();
    expect(screen.queryByTestId('mudrec-save-diary')).toBeNull();

    rerender(<MudrecEntryList entries={[{ ...entry, answerDiary: { state: 'queued' } }]} />);
    expect(screen.getByText(ANSWER_DIARY_QUEUED_LABEL)).toBeTruthy();

    rerender(
      <MudrecEntryList
        entries={[{ ...entry, answerDiary: { state: 'error', message: 'Дневник не найден' } }]}
      />,
    );
    expect(screen.getByTestId('mudrec-save-diary')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Дневник не найден');
  });

  it('GET /status и история возвращают поле diary после перезапуска', async () => {
    const entry = card('about_me', { status: 'pending', answer: undefined });
    const checkedAt = Date.parse('2026-12-05T21:00:00.000Z');
    const queued = {
      ...entry,
      mentor: { state: 'queued_offline' as const, checkedAt },
    };
    const updated = await pullMentorStatus(
      [queued],
      'http://127.0.0.1:8765',
      jsonFetch({ mentor: 'sent', diary: 'written' }),
      checkedAt + 30_000,
    );
    expect(updated[0]?.answerDiary).toEqual({ state: 'written' });
    expect(updated[0]?.status).not.toBe('diary');

    saveEntries([
      { ...entry, status: 'diary', answer: 'уже был', answerDiary: { state: 'queued' } },
    ]);
    expect(loadEntries()[0]?.answerDiary).toEqual({ state: 'queued' });
    saveEntries([{ ...entry, status: 'diary', answer: 'само' }]);
    expect(loadEntries()[0]?.status).toBe('answered');
    expect(loadEntries()[0]?.answerDiary).toBeUndefined();
  });

  it('окно инструментов встаёт у переданного выделения, а не у правого края', () => {
    render(
      <MudrecComposer
        quote='фрагмент'
        book={{ title: 'Книга', author: 'Автор' }}
        location={{ cfi: '', chapter: '', page: null, percent: null }}
        source='card'
        anchor={{ left: 32, top: 140, width: 180, height: 22 }}
        onClose={() => {}}
        onSubmit={async () => ({ ok: true })}
      />,
    );
    const menu = screen.getByTestId('mudrec-composer');
    expect(Number.parseFloat(menu.style.left)).toBeLessThan(200);
    expect(Number.parseFloat(menu.style.top)).toBeGreaterThan(140);
  });
});
