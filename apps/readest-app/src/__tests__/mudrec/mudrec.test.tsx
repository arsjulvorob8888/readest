import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { loadShortcuts } from '@/helpers/shortcuts';
import { fetchAnswers, postCommand, type RelayFetch } from '@/mudrec/client';
import { MUDREC_COMMANDS } from '@/mudrec/commands';
import { SafeMarkdown } from '@/mudrec/markdown';
import {
  ANSWER_LATE_MESSAGE,
  ANSWER_WAIT_LIMIT_MS,
  DEFAULT_RELAY_URL,
  RELAY_DOWN_MESSAGE,
  RELAY_UNREACHABLE_MESSAGE,
  STATUS_LABEL,
} from '@/mudrec/messages';
import { buildRequest, parseTags } from '@/mudrec/payload';
import {
  applyAnswers,
  enqueueAndSend,
  hasMudrecWork,
  pullAnswers,
  retryQueued,
} from '@/mudrec/queue';
import { normalizeRelayUrl, relayEndpoint } from '@/mudrec/relayUrl';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry, MudrecSelectionInput } from '@/mudrec/types';
import MudrecComposer from '@/mudrec/ui/MudrecComposer';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import MudrecPanel from '@/mudrec/ui/MudrecPanel';
import { createMockRelay } from './mockRelay';

afterEach(() => {
  cleanup();
});

const fixedNow = () => new Date('2026-12-04T20:00:00.000Z');
const fixedId = () => '11111111-1111-4111-8111-111111111111';
const RELAY = 'http://127.0.0.1:8765';

const relayJson =
  (body: unknown, status = 200): RelayFetch =>
  async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

const sentPending = (): MudrecEntry => ({
  request: buildRequest(selection(), { now: fixedNow, requestId: fixedId }),
  status: 'pending',
  delivery: 'sent',
});

const selection = (
  command: MudrecSelectionInput['command'] = 'explain_simple',
): MudrecSelectionInput => ({
  command,
  quote: 'Человек есть мера всех вещей.',
  thought: 'моя мысль',
  tags: ['мера', 'софист'],
  book: { title: 'Алиса', author: 'Кэрролл' },
  location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 },
});

describe('формат запроса к реле', () => {
  it('собирает JSON контракта без лишних полей', () => {
    const request = buildRequest(selection(), { now: fixedNow, requestId: fixedId });
    expect(request).toEqual({
      request_id: fixedId(),
      command: 'Объяснить простыми словами',
      quote: 'Человек есть мера всех вещей.',
      thought: 'моя мысль',
      tags: ['мера', 'софист'],
      book: { title: 'Алиса', author: 'Кэрролл' },
      location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 },
      created_at: '2026-12-04T20:00:00.000Z',
    });
    expect(Object.keys(request).sort()).toEqual(
      [
        'book',
        'command',
        'created_at',
        'location',
        'quote',
        'request_id',
        'tags',
        'thought',
      ].sort(),
    );
  });

  it('режет теги и не принимает логин в адресе реле', () => {
    expect(parseTags(' один, два, один ; три ')).toEqual(['один', 'два', 'три']);
    expect(() => normalizeRelayUrl('http://user:secret@127.0.0.1:8765')).toThrow(/токен/);
    expect(normalizeRelayUrl('http://127.0.0.1:8765/')).toBe('http://127.0.0.1:8765');
    expect(DEFAULT_RELAY_URL).toBe('http://127.0.0.1:8765');
    expect(relayEndpoint(DEFAULT_RELAY_URL, '/command')).toBe('http://127.0.0.1:8765/command');
  });

  it('CSP и capability Tauri пускают реле на 127.0.0.1:8765', () => {
    const root = resolve(__dirname, '../../../src-tauri');
    const conf = readFileSync(resolve(root, 'tauri.conf.json'), 'utf8');
    const caps = readFileSync(resolve(root, 'capabilities/default.json'), 'utf8');
    expect(conf).toContain('http://127.0.0.1:8765');
    expect(caps).toContain('http://127.0.0.1:8765');
  });

  it('POST не несёт заголовков с ключом', async () => {
    const relay = createMockRelay();
    const request = buildRequest(selection(), { now: fixedNow, requestId: fixedId });
    await postCommand('http://127.0.0.1:8765', request, relay.fetch);
    expect(relay.requests).toHaveLength(1);
    expect(relay.requests[0]).toEqual(request);
  });
});

describe('очередь при недоступном реле', () => {
  it('сохраняет запрос и повторяет отправку, когда реле оживает', async () => {
    const relay = createMockRelay();
    relay.down = true;
    const first = await enqueueAndSend(selection('diary'), {
      relayUrl: 'http://127.0.0.1:8765',
      entries: [],
      fetchImpl: relay.fetch,
      now: fixedNow,
      requestId: fixedId,
    });
    expect(first.message).toBe(RELAY_DOWN_MESSAGE);
    expect(first.entries[0]?.delivery).toBe('queued');
    expect(first.entries[0]?.status).toBe('pending');
    expect(relay.requests).toHaveLength(0);

    relay.down = false;
    const retried = await retryQueued(first.entries, 'http://127.0.0.1:8765', relay.fetch);
    expect(retried[0]?.delivery).toBe('sent');
    expect(retried[0]?.notice).toBeUndefined();
    expect(relay.requests[0]?.command).toBe('В дневник');
  });
});

describe('отображение ответа и экранирование', () => {
  it('показывает цитату, статус и ответ как текст', () => {
    const pendingRequest = buildRequest(selection('diary'), {
      now: fixedNow,
      requestId: () => '22222222-2222-4222-8222-222222222222',
    });
    const answeredRequest = buildRequest(selection(), { now: fixedNow, requestId: fixedId });
    const pending: MudrecEntry = { request: pendingRequest, status: 'pending', delivery: 'sent' };
    const answered = applyAnswers(
      [{ request: answeredRequest, status: 'pending', delivery: 'sent' }],
      [
        {
          request_id: answeredRequest.request_id,
          status: 'answered',
          answer: '**Мудрец**\n\n<script>alert(1)</script>\n\n- мысль',
        },
      ],
    )[0]!;
    render(
      <MudrecEntryList
        entries={[pending, answered]}
        now={Date.parse('2026-12-04T20:00:00.000Z')}
      />,
    );
    expect(screen.getByText(STATUS_LABEL.pending)).toBeTruthy();
    expect(screen.getByText(STATUS_LABEL.answered)).toBeTruthy();
    expect(screen.getAllByText(answeredRequest.quote, { exact: false }).length).toBeGreaterThan(0);
    expect(document.querySelector('.mudrec-dot')).toBeTruthy();
    expect(document.querySelector('.mudrec-card')).toBeTruthy();
    const strong = document.querySelector('strong');
    expect(strong?.textContent).toBe('Мудрец');
    expect(document.querySelector('script')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    expect(document.body.textContent).toContain('<script>alert(1)</script>');
  });

  it('не создаёт ссылку из javascript: и из сырого HTML', () => {
    const { container } = render(
      <SafeMarkdown
        source={
          '[клик](javascript:alert(1))\n\n<img src=x onerror=alert(1)>\n\n[сайт](https://example.com)'
        }
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    const links = [...container.querySelectorAll('a')];
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('https://example.com');
    expect(container.textContent).toContain('клик');
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('палитра отдаёт выбранную цифрой команду вместе с мыслью и тегами', async () => {
    const sent: MudrecSelectionInput[] = [];
    render(
      <MudrecComposer
        quote='Цитата'
        book={{ title: 'Книга', author: 'Автор' }}
        location={{ cfi: '', chapter: '', page: null, percent: null }}
        source='palette'
        onClose={() => {}}
        onSubmit={async (input) => {
          sent.push(input);
          return { ok: true };
        }}
      />,
    );
    expect(screen.getAllByTestId('mudrec-command')).toHaveLength(MUDREC_COMMANDS.length);
    fireEvent.change(screen.getByPlaceholderText('Моя мысль, если есть'), {
      target: { value: 'заметка' },
    });
    fireEvent.change(screen.getByPlaceholderText('Теги через запятую'), {
      target: { value: 'тег' },
    });
    fireEvent.keyDown(window, { key: '2' });
    await waitFor(() => expect(sent[0]?.command).toBe('deepen'));
    expect(sent[0]?.thought).toBe('заметка');
    expect(sent[0]?.tags).toEqual(['тег']);
  });
});

describe('команда «О, это про меня!»', () => {
  afterEach(() => {
    useMudrecStore.setState({
      entries: [],
      relayUrl: RELAY,
      hydrated: false,
      relayUnreachable: false,
    });
  });

  it('стоит сразу после разбора и уходит в реле теми же полями', () => {
    const labels = MUDREC_COMMANDS.map((command) => command.label);
    const deepenAt = labels.indexOf('Разобрать и углубиться');
    expect(labels[deepenAt + 1]).toBe('О, это про меня!');
    const command = MUDREC_COMMANDS[deepenAt + 1];
    if (!command || command.label !== 'О, это про меня!') return;

    const request = buildRequest(selection(command.id), { now: fixedNow, requestId: fixedId });
    expect(request.command).toBe('О, это про меня!');
    expect(request).toEqual({
      request_id: fixedId(),
      command: 'О, это про меня!',
      quote: 'Человек есть мера всех вещей.',
      thought: 'моя мысль',
      tags: ['мера', 'софист'],
      book: { title: 'Алиса', author: 'Кэрролл' },
      location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 },
      created_at: '2026-12-04T20:00:00.000Z',
    });

    const doc = readFileSync(resolve(__dirname, '../../../../../docs/putin-relay-api.md'), 'utf8');
    const deepen = doc.indexOf('`Разобрать и углубиться`');
    const mine = doc.indexOf('`О, это про меня!`');
    const debate = doc.indexOf('`Спор с автором`');
    expect(mine).toBeGreaterThan(deepen);
    expect(debate).toBeGreaterThan(mine);
    expect(doc).toContain('Одна из девяти строк');
  });

  it('в меню стоит с сердцем, цифра выбирает её, карточка носит метку', async () => {
    const labels = MUDREC_COMMANDS.map((command) => command.label);
    const deepenAt = labels.indexOf('Разобрать и углубиться');
    expect(labels[deepenAt + 1]).toBe('О, это про меня!');
    const command = MUDREC_COMMANDS[deepenAt + 1];
    if (!command) return;

    const sent: MudrecSelectionInput[] = [];
    render(
      <MudrecComposer
        quote='Цитата'
        book={{ title: 'Книга', author: 'Автор' }}
        location={{ cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 }}
        source='menu'
        onClose={() => {}}
        onSubmit={async (input) => {
          sent.push(input);
          return { ok: true };
        }}
      />,
    );

    const button = screen.queryByRole('button', { name: 'О, это про меня!' });
    expect(button).toBeTruthy();
    expect(button?.querySelector('.mudrec-cmd-icon')?.textContent).toBe('♥');
    expect(screen.getByText('Цифры 1–9 выбирают команду')).toBeTruthy();
    const buttons = screen.getAllByTestId('mudrec-command');
    expect(buttons[deepenAt + 1]?.textContent).toContain('О, это про меня!');

    fireEvent.keyDown(window, { key: String(deepenAt + 2) });
    await waitFor(() => expect(sent[0]?.command).toBe(command.id));
    expect(sent[0]).toMatchObject({
      quote: 'Цитата',
      thought: '',
      tags: [],
      book: { title: 'Книга', author: 'Автор' },
      location: { cfi: 'epubcfi(/6/4)', chapter: 'Глава I', page: 3, percent: 12.5 },
    });

    const request = buildRequest(
      {
        ...selection(command.id),
        thought: '',
        tags: [],
      },
      { now: fixedNow, requestId: fixedId },
    );
    useMudrecStore.setState({
      entries: [
        {
          request,
          status: 'answered',
          delivery: 'sent',
          answer: 'Узнаю себя в этой фразе.',
        },
      ],
      relayUrl: RELAY,
      hydrated: true,
      relayUnreachable: false,
    });
    render(<MudrecPanel />);
    const panel = screen.getByTestId('mudrec-panel');
    expect(panel.textContent).toContain('О, это про меня!');
    expect(screen.getByText('Узнаю себя в этой фразе.')).toBeTruthy();
    expect(screen.getByText(STATUS_LABEL.answered)).toBeTruthy();
  });

  it('девятая цифра по-прежнему выбирает последнюю команду', async () => {
    expect(MUDREC_COMMANDS).toHaveLength(9);
    const sent: MudrecSelectionInput[] = [];
    render(
      <MudrecComposer
        quote='Цитата'
        book={{ title: 'Книга', author: 'Автор' }}
        location={{ cfi: '', chapter: '', page: null, percent: null }}
        source='palette'
        onClose={() => {}}
        onSubmit={async (input) => {
          sent.push(input);
          return { ok: true };
        }}
      />,
    );
    fireEvent.keyDown(window, { key: '9' });
    await waitFor(() => expect(sent[0]?.command).toBe(MUDREC_COMMANDS[8]?.id));
  });
});

describe('старый формат ответов реле', () => {
  it('переводит items с русскими статусами в answers', async () => {
    const answers = await fetchAnswers(
      RELAY,
      '2026-12-05T08:00:00.000Z',
      relayJson({
        items: [
          {
            request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            status: 'ждёт ответа',
            answer: '',
            updated_at: '2026-12-05T09:00:00.000Z',
          },
          {
            request_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            status: 'ответ получен',
            answer: 'Коротко: мера.',
            updated_at: '2026-12-05T09:01:00.000Z',
          },
          {
            request_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            status: 'записано в дневник',
            answer: 'Легло в дневник.',
            updated_at: '2026-12-05T09:02:00.000Z',
          },
          {
            request_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            status: 'ошибка',
            answer: 'Не записалось.',
            updated_at: '2026-12-05T09:03:00.000Z',
          },
        ],
      }),
    );
    expect(answers).toEqual([
      { request_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', status: 'pending' },
      {
        request_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        status: 'answered',
        answer: 'Коротко: мера.',
      },
      {
        request_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        status: 'diary',
        answer: 'Легло в дневник.',
      },
      {
        request_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        status: 'error',
        error: 'Не записалось.',
      },
    ]);
  });

  it('неизвестный статус старого формата становится error и не теряется', async () => {
    const answers = await fetchAnswers(
      RELAY,
      '2026-12-05T08:00:00.000Z',
      relayJson({
        items: [
          {
            request_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            status: 'принято',
            answer: 'черновик',
            updated_at: '2026-12-05T09:04:00.000Z',
          },
        ],
      }),
    );
    expect(answers).toEqual([
      {
        request_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        status: 'error',
        error: 'черновик',
      },
    ]);
  });

  it('основной конверт answers остаётся главным, если пришли оба', async () => {
    const answers = await fetchAnswers(
      RELAY,
      '2026-12-05T08:00:00.000Z',
      relayJson({
        answers: [
          {
            request_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            status: 'answered',
            answer: 'новый',
          },
        ],
        items: [
          {
            request_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            status: 'ошибка',
            answer: 'старый',
            updated_at: '2026-12-05T09:05:00.000Z',
          },
        ],
      }),
    );
    expect(answers).toEqual([
      {
        request_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        status: 'answered',
        answer: 'новый',
      },
    ]);
  });

  it('ответ в старом формате снимает ожидание с карточки', async () => {
    const entry = sentPending();
    const pulled = await pullAnswers(
      [entry],
      RELAY,
      relayJson({
        items: [
          {
            request_id: entry.request.request_id,
            status: 'ответ получен',
            answer: 'Вот разбор.',
            updated_at: '2026-12-05T09:06:00.000Z',
          },
        ],
      }),
    );
    expect(pulled).toEqual(
      expect.objectContaining({
        relayUnreachable: false,
        entries: [expect.objectContaining({ status: 'answered', answer: 'Вот разбор.' })],
      }),
    );
  });
});

describe('карточка не висит молча', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useMudrecStore.setState({
      entries: [],
      relayUrl: RELAY,
      hydrated: false,
      relayUnreachable: false,
    });
  });

  it('держит порог ожидания в константе на 5 минут', () => {
    expect(ANSWER_WAIT_LIMIT_MS).toBe(5 * 60 * 1000);
  });

  it('ровно через 5 минут всё ещё пишет «жду ответ…»', () => {
    const entry = sentPending();
    const now = Date.parse(entry.request.created_at) + ANSWER_WAIT_LIMIT_MS;
    render(<MudrecEntryList entries={[entry]} now={now} />);
    expect(screen.getByText(STATUS_LABEL.pending)).toBeTruthy();
    expect(screen.queryByText(ANSWER_LATE_MESSAGE)).toBeNull();
  });

  it('дольше 5 минут пишет, что ответа нет, и опрос можно продолжать', () => {
    const entry = sentPending();
    const now = Date.parse(entry.request.created_at) + ANSWER_WAIT_LIMIT_MS + 1;
    render(<MudrecEntryList entries={[entry]} now={now} />);
    expect(screen.getByText(ANSWER_LATE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(STATUS_LABEL.pending)).toBeNull();
    expect(entry.status).toBe('pending');
    expect(hasMudrecWork([entry])).toBe(true);
  });

  it('сетевая ошибка оставляет карточку в ожидании и просит проверить реле', async () => {
    const relay = createMockRelay();
    relay.down = true;
    const entry = sentPending();
    const pulled = await pullAnswers([entry], RELAY, relay.fetch);
    expect(pulled).toEqual(
      expect.objectContaining({
        relayUnreachable: true,
        entries: [expect.objectContaining({ status: 'pending', delivery: 'sent' })],
      }),
    );
    expect(hasMudrecWork(pulled.entries)).toBe(true);
    render(
      <MudrecEntryList
        entries={pulled.entries}
        relayUnreachable
        now={Date.parse(entry.request.created_at)}
      />,
    );
    expect(screen.getByText(RELAY_UNREACHABLE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(STATUS_LABEL.pending)).toBeNull();
    expect(screen.queryByText(ANSWER_LATE_MESSAGE)).toBeNull();
  });

  it('ответ не 2xx тоже считается потерей связи', async () => {
    const relay = createMockRelay();
    relay.failStatus = 502;
    const pulled = await pullAnswers([sentPending()], RELAY, relay.fetch);
    expect(pulled).toEqual(expect.objectContaining({ relayUnreachable: true }));
  });

  it('после ответа карточка обновляется, даже если раньше связи не было', async () => {
    const relay = createMockRelay();
    const entry = sentPending();
    relay.requests.push(entry.request);
    relay.down = true;
    const down = await pullAnswers([entry], RELAY, relay.fetch);
    expect(down).toEqual(expect.objectContaining({ relayUnreachable: true }));

    relay.down = false;
    relay.answers = [
      { request_id: entry.request.request_id, status: 'answered', answer: 'Готово.' },
    ];
    const up = await pullAnswers(down.entries, RELAY, relay.fetch);
    expect(up.relayUnreachable).toBe(false);
    expect(up.entries[0]).toMatchObject({ status: 'answered', answer: 'Готово.' });

    render(<MudrecEntryList entries={up.entries} now={Date.parse(entry.request.created_at)} />);
    expect(screen.getByText(STATUS_LABEL.answered)).toBeTruthy();
    expect(screen.getByText('Готово.')).toBeTruthy();
    expect(screen.queryByText(RELAY_UNREACHABLE_MESSAGE)).toBeNull();
    expect(screen.queryByText(STATUS_LABEL.pending)).toBeNull();
  });

  it('панель показывает обрыв связи вместо вечного ожидания', async () => {
    const entry = sentPending();
    useMudrecStore.setState({
      entries: [entry],
      relayUrl: RELAY,
      hydrated: true,
      relayUnreachable: true,
    });
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    render(<MudrecPanel />);
    expect(await screen.findByText(RELAY_UNREACHABLE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(STATUS_LABEL.pending)).toBeNull();
  });

  it('опрос помечает реле недоступным и не снимает ожидание', async () => {
    const entry = sentPending();
    useMudrecStore.setState({
      entries: [entry],
      relayUrl: RELAY,
      hydrated: true,
      relayUnreachable: false,
    });
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    await useMudrecStore.getState().tick();
    expect(useMudrecStore.getState().relayUnreachable).toBe(true);
    expect(useMudrecStore.getState().entries[0]?.status).toBe('pending');
    expect(hasMudrecWork(useMudrecStore.getState().entries)).toBe(true);
  });
});

describe('горячая клавиша', () => {
  it('Ctrl+Shift+K не совпадает с автоскроллом и другими командами', () => {
    const shortcuts = loadShortcuts();
    expect(shortcuts.onMudrecCommandPalette.keys).toEqual(['ctrl+shift+k', 'cmd+shift+k']);
    expect(shortcuts.onToggleAutoScroll.keys).toContain('shift+a');
    const taken = new Set(shortcuts.onMudrecCommandPalette.keys);
    for (const [name, entry] of Object.entries(shortcuts)) {
      if (name === 'onMudrecCommandPalette') continue;
      for (const key of entry.keys) expect(taken.has(key)).toBe(false);
    }
  });
});
