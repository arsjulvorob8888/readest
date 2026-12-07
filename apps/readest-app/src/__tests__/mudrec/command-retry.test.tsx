import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RelayFetch } from '@/mudrec/client';
import {
  COMMAND_RETRY_BACKOFF_MS,
  COMMAND_RETRY_LIMIT,
  RELAY_POST_TIMEOUT_MS,
} from '@/mudrec/messages';
import { enqueueAndSend, retryQueued } from '@/mudrec/queue';
import { loadEntries, saveEntries } from '@/mudrec/storage';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry, MudrecSelectionInput } from '@/mudrec/types';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';

const NOW = Date.parse('2026-12-06T21:00:00.000Z');

const input = (command: MudrecSelectionInput['command'] = 'diary'): MudrecSelectionInput => ({
  command,
  quote: 'цитата для дневника',
  thought: '',
  tags: [],
  book: { title: 'Книга', author: 'Автор' },
  location: { cfi: 'epubcfi(/6/4)', chapter: 'I', page: 2, percent: 4 },
});

const sendAt = (command: MudrecSelectionInput['command'], fetchImpl: RelayFetch, now = NOW) =>
  enqueueAndSend(input(command), {
    relayUrl: 'http://127.0.0.1:8765',
    entries: [],
    fetchImpl,
    now: () => new Date(now),
    requestId: () => '11111111-1111-4111-8111-111111111111',
  });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  useMudrecStore.setState({
    entries: [],
    relayUrl: 'http://127.0.0.1:8765',
    hydrated: true,
    relayUnreachable: false,
  });
});

describe('повтор POST /command', () => {
  it('ждёт ответ дольше 60 секунд', () => {
    expect(RELAY_POST_TIMEOUT_MS).toBeGreaterThan(60_000);
  });

  it('после 200 не шлёт request_id снова, даже если карточку вернуть в очередь', async () => {
    let posts = 0;
    const fetchImpl: RelayFetch = async (url, init) => {
      if (init?.method === 'POST' && url.endsWith('/command')) posts += 1;
      return { ok: true, status: 200, json: async () => ({ diary: 'queued' }) };
    };
    const first = await sendAt('diary', fetchImpl);
    const card = first.entries[0];
    expect(card?.accepted).toBe(true);
    expect(card?.diaryWrite).toEqual({ state: 'queued' });
    expect(posts).toBe(1);
    saveEntries(first.entries);
    expect(loadEntries()[0]?.accepted).toBe(true);

    const reopened: MudrecEntry = { ...loadEntries()[0]!, delivery: 'queued' };
    for (let step = 0; step < 20; step += 1) {
      await retryQueued(
        [reopened],
        'http://127.0.0.1:8765',
        fetchImpl,
        undefined,
        NOW + step * 4000,
      );
    }
    expect(posts).toBe(1);
  });

  it('200 с diary_error окончателен и показывает текст реле', async () => {
    const cases = [
      { diary_error: 'rate_limited', message: 'Подождите минуту' },
      { diary_error: 'replay_held', message: 'Эта запись уже уходила' },
    ];
    for (const body of cases) {
      let posts = 0;
      const fetchImpl: RelayFetch = async (_url, init) => {
        if (init?.method === 'POST') posts += 1;
        return { ok: true, status: 200, json: async () => body };
      };
      const result = await sendAt('diary', fetchImpl);
      const card = result.entries[0];
      expect(card?.accepted).toBe(true);
      expect(card?.delivery).toBe('sent');
      expect(card?.diaryWrite).toEqual({ state: 'error', detail: body.message });
      render(<MudrecEntryList entries={[card!]} />);
      expect(screen.getByText(body.message)).toBeTruthy();
      for (let step = 0; step < 20; step += 1) {
        await retryQueued(
          result.entries,
          'http://127.0.0.1:8765',
          fetchImpl,
          undefined,
          NOW + step,
        );
      }
      expect(posts).toBe(1);
      cleanup();
    }
  });

  it('повторяет сеть и 5xx по паузам и не чаще одного раза на срок', async () => {
    let posts = 0;
    let mode: 'down' | '500' | 'ok' = 'down';
    const fetchImpl: RelayFetch = async () => {
      posts += 1;
      if (mode === 'down') throw new TypeError('Failed to fetch');
      if (mode === '500') {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
      }
      return { ok: true, status: 200, json: async () => ({ mentor: 'sent' }) };
    };
    const first = await sendAt('explain_simple', fetchImpl);
    expect(posts).toBe(1);
    expect(first.entries[0]?.accepted).toBeUndefined();
    expect(first.entries[0]?.postRetryAt).toBe(NOW + COMMAND_RETRY_BACKOFF_MS[0]);

    let entries = first.entries;
    for (let poll = 0; poll < 20; poll += 1) {
      entries = await retryQueued(
        entries,
        'http://127.0.0.1:8765',
        fetchImpl,
        undefined,
        NOW + 1000,
      );
    }
    expect(posts).toBe(1);

    mode = '500';
    entries = await retryQueued(
      entries,
      'http://127.0.0.1:8765',
      fetchImpl,
      undefined,
      NOW + COMMAND_RETRY_BACKOFF_MS[0],
    );
    expect(posts).toBe(2);
    expect(entries[0]?.postRetryAt).toBe(
      NOW + COMMAND_RETRY_BACKOFF_MS[0] + COMMAND_RETRY_BACKOFF_MS[1],
    );

    const early = await retryQueued(
      entries,
      'http://127.0.0.1:8765',
      fetchImpl,
      undefined,
      NOW + COMMAND_RETRY_BACKOFF_MS[0] + 1000,
    );
    expect(posts).toBe(2);
    expect(early[0]?.postAttempts).toBe(2);

    mode = 'ok';
    const due = NOW + COMMAND_RETRY_BACKOFF_MS[0] + COMMAND_RETRY_BACKOFF_MS[1];
    const accepted = await retryQueued(entries, 'http://127.0.0.1:8765', fetchImpl, undefined, due);
    expect(posts).toBe(3);
    expect(accepted[0]?.accepted).toBe(true);
    for (let poll = 0; poll < 20; poll += 1) {
      await retryQueued(
        accepted,
        'http://127.0.0.1:8765',
        fetchImpl,
        undefined,
        due + poll * 60_000,
      );
    }
    expect(posts).toBe(3);
    expect(COMMAND_RETRY_LIMIT).toBe(5);
    expect(COMMAND_RETRY_BACKOFF_MS).toEqual([5_000, 30_000, 120_000, 600_000]);
  });

  it('после пяти обрывов больше не вызывает POST', async () => {
    let posts = 0;
    const fetchImpl: RelayFetch = async () => {
      posts += 1;
      throw new TypeError('Failed to fetch');
    };
    let entries = (await sendAt('diary', fetchImpl)).entries;
    let now = NOW;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      now = entries[0]?.postRetryAt ?? now;
      entries = await retryQueued(entries, 'http://127.0.0.1:8765', fetchImpl, undefined, now);
    }
    expect(posts).toBe(COMMAND_RETRY_LIMIT);
    expect(entries[0]?.delivery).toBe('sent');
    expect(entries[0]?.accepted).toBeUndefined();
    const later = await retryQueued(
      entries,
      'http://127.0.0.1:8765',
      fetchImpl,
      undefined,
      now + 24 * 60 * 60 * 1000,
    );
    expect(posts).toBe(COMMAND_RETRY_LIMIT);
    expect(later[0]?.delivery).toBe('sent');
  });
});

describe('POST /diary/save только по кнопке', () => {
  it('опрос и повтор очереди этот адрес не вызывают', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', (async (url: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (String(url).includes('/diary/save')) {
        return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
      }
      if (String(url).includes('/command')) {
        return { ok: true, status: 200, json: async () => ({ diary: 'written' }) };
      }
      return { ok: true, status: 200, json: async () => ({ answers: [] }) };
    }) as typeof fetch);
    useMudrecStore.setState({
      entries: [],
      relayUrl: 'http://127.0.0.1:8765',
      hydrated: true,
      relayUnreachable: false,
    });
    await useMudrecStore.getState().submit(input('explain_simple'));
    for (let step = 0; step < 5; step += 1) await useMudrecStore.getState().tick();
    expect(calls.some((call) => call.includes('/diary/save'))).toBe(false);
    const id = useMudrecStore.getState().entries[0]?.request.request_id;
    expect(id).toBeTruthy();
    await useMudrecStore.getState().saveToDiary(id!);
    expect(calls.filter((call) => call.includes('/diary/save'))).toHaveLength(1);
  });

  it('кнопка карточки — единственный вызов из интерфейса, и без клика его нет', () => {
    const clicks: string[] = [];
    const entry: MudrecEntry = {
      request: {
        request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        command: 'Разобрать и углубиться',
        quote: 'цитата',
        thought: '',
        tags: [],
        book: { title: 'Книга', author: 'Автор' },
        location: { cfi: '', chapter: '', page: null, percent: null },
        created_at: '2026-12-06T21:00:00.000Z',
      },
      status: 'answered',
      delivery: 'sent',
      answer: 'ответ',
      accepted: true,
    };
    render(<MudrecEntryList entries={[entry]} onSaveDiary={async (id) => void clicks.push(id)} />);
    expect(clicks).toEqual([]);
    fireEvent.click(screen.getByTestId('mudrec-save-diary'));
    expect(clicks).toEqual([entry.request.request_id]);

    const root = resolve(__dirname, '../../mudrec');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, name.name);
        if (name.isDirectory()) walk(path);
        else if (name.name.endsWith('.ts') || name.name.endsWith('.tsx')) files.push(path);
      }
    };
    walk(root);
    const callers = files
      .filter((file) => readFileSync(file, 'utf8').includes('postDiarySave'))
      .map((file) => file.slice(root.length))
      .sort();
    expect(callers).toEqual(['/client.ts', '/store.ts']);
  });
});
