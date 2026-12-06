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
  MENTOR_SLOW_AFTER_MS,
  MENTOR_STATUS_POLL_MS,
  RELAY_DOWN_MESSAGE,
  RELAY_UNREACHABLE_MESSAGE,
  STATUS_LABEL,
} from '@/mudrec/messages';
import { buildRequest, MUDREC_ANSWER_TAG, parseTags } from '@/mudrec/payload';
import { copyBelongsToMudrecCard, readMudrecCardSelection } from '@/mudrec/selection';
import { loadEntries, saveEntries } from '@/mudrec/storage';
import {
  applyAnswers,
  enqueueAndSend,
  hasMudrecWork,
  pullAnswers,
  pullMentorStatus,
  retryQueued,
} from '@/mudrec/queue';
import {
  DIARY_ERROR_LABEL,
  DIARY_QUEUED_LABEL,
  DIARY_UNREACHABLE_LABEL,
  DIARY_WRITING_LABEL,
  MENTOR_AUTH_LABEL,
  MENTOR_QUEUED_TEXT,
  MENTOR_RELAY_DOWN_LABEL,
  MENTOR_SLOW_TEXT,
  diaryNotFoundToast,
  diaryWriteFromBody,
  formatRetryClock,
  mentorFromBody,
} from '@/mudrec/relayResult';
import { normalizeRelayUrl, relayEndpoint } from '@/mudrec/relayUrl';
import { useMudrecStore } from '@/mudrec/store';
import type { MudrecEntry, MudrecSelectionInput } from '@/mudrec/types';
import MudrecComposer from '@/mudrec/ui/MudrecComposer';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import MudrecPanel from '@/mudrec/ui/MudrecPanel';
import { writeTextToClipboard } from '@/utils/clipboard';
import { eventDispatcher } from '@/utils/event';
import { createMockRelay } from './mockRelay';

vi.mock('@/utils/clipboard', () => ({
  writeTextToClipboard: vi.fn(async () => true),
}));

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
    expect(request).not.toHaveProperty('source');
    expect(request).not.toHaveProperty('origin');
    expect(request.tags).not.toContain(MUDREC_ANSWER_TAG);
  });

  it('из карточки ответа добавляет source, родителя и тег, не меняя книгу и место', () => {
    const parent = selection();
    const request = buildRequest(
      {
        ...selection('diary'),
        quote: 'фрагмент ответа',
        thought: 'родилась здесь',
        tags: ['мера', MUDREC_ANSWER_TAG, 'мера'],
        origin: { command: 'Объяснить простыми словами', quote: parent.quote },
      },
      { now: fixedNow, requestId: fixedId },
    );
    expect(request).toMatchObject({
      command: 'В дневник',
      quote: 'фрагмент ответа',
      thought: 'родилась здесь',
      book: parent.book,
      location: parent.location,
      source: 'mentor-answer',
      origin: { command: 'Объяснить простыми словами', quote: parent.quote },
    });
    expect(request.tags[0]).toBe(MUDREC_ANSWER_TAG);
    expect(request.tags.filter((tag) => tag === MUDREC_ANSWER_TAG)).toHaveLength(1);
    expect(request.tags).toContain('мера');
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
    expect(first.entries[0]?.diaryWrite?.state).toBe('unreachable');
    expect(relay.requests).toHaveLength(0);

    relay.down = false;
    const retried = await retryQueued(
      first.entries,
      'http://127.0.0.1:8765',
      relay.fetch,
      undefined,
      fixedNow().getTime() + 5000,
    );
    expect(retried[0]?.delivery).toBe('sent');
    expect(retried[0]?.notice).toBeUndefined();
    expect(retried[0]?.diaryWrite?.state).toBe('written');
    expect(retried[0]?.status).toBe('diary');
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

  it('нумерует рыхлый список 1, 2, 3, 4, а не единицей на каждый пункт', () => {
    const { container } = render(
      <SafeMarkdown
        source={[
          'Сильнейшая версия позиции автора:',
          '',
          '1. Здоровье — это дело, а не пауза.',
          '',
          '2. Честность в мелочах.',
          '',
          '3. Короткое письмо — знак уважения.',
          '',
          '4. Зрелая связь не держится на отчётах.',
          '',
          'Где граница: дальше уже характер.',
        ].join('\n')}
      />,
    );
    const lists = [...container.querySelectorAll('ol')];
    expect(lists).toHaveLength(1);
    expect(lists[0]?.getAttribute('start')).toBe('1');
    expect(
      [...(lists[0]?.children ?? [])]
        .filter((node) => node.tagName === 'LI')
        .map((node) => node.textContent),
    ).toEqual([
      'Здоровье — это дело, а не пауза.',
      'Честность в мелочах.',
      'Короткое письмо — знак уважения.',
      'Зрелая связь не держится на отчётах.',
    ]);
    const paragraphs = [...container.querySelectorAll('p')].map((node) => node.textContent);
    expect(paragraphs).toEqual([
      'Сильнейшая версия позиции автора:',
      'Где граница: дальше уже характер.',
    ]);
  });

  it('нумерует плотный список подряд и список, который начинается не с 1', () => {
    const tight = render(<SafeMarkdown source={'1. первый\n2. второй\n3. третий'} />);
    const tightLists = [...tight.container.querySelectorAll('ol')];
    expect(tightLists).toHaveLength(1);
    expect(tightLists[0]?.getAttribute('start')).toBe('1');
    expect(tightLists[0]?.querySelectorAll('li')).toHaveLength(3);

    const loose = render(<SafeMarkdown source={'3. третий\n\n4. четвёртый\n\n\n5. пятый'} />);
    const looseLists = [...loose.container.querySelectorAll('ol')];
    expect(looseLists).toHaveLength(1);
    expect(looseLists[0]?.getAttribute('start')).toBe('3');
    expect(
      [...(looseLists[0]?.children ?? [])]
        .filter((node) => node.tagName === 'LI')
        .map((node) => node.textContent),
    ).toEqual(['третий', 'четвёртый', 'пятый']);
  });

  it('не склеивает нумерацию через абзац и не трогает список, цитату и жирный текст', () => {
    const { container } = render(
      <SafeMarkdown
        source={[
          '**жирный** и *курсив*',
          '',
          '- один',
          '- два',
          '',
          '> цитата наставника',
          '',
          '1. первый пункт',
          '',
          'между списками',
          '',
          '8. снова с восьми',
          '9. и девять',
        ].join('\n')}
      />,
    );
    expect(container.querySelector('strong')?.textContent).toBe('жирный');
    expect(container.querySelector('em')?.textContent).toBe('курсив');
    expect([...container.querySelectorAll('ul > li')].map((node) => node.textContent)).toEqual([
      'один',
      'два',
    ]);
    expect(container.querySelector('blockquote')?.textContent).toBe('цитата наставника');
    const lists = [...container.querySelectorAll('ol')];
    expect(lists.map((ol) => ol.getAttribute('start'))).toEqual(['1', '8']);
    expect(
      lists.map((ol) =>
        [...ol.children].filter((node) => node.tagName === 'LI').map((node) => node.textContent),
      ),
    ).toEqual([['первый пункт'], ['снова с восьми', 'и девять']]);
    expect(container.textContent).toContain('между списками');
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
    expect(sent[0]?.origin).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Копировать' })).toBeNull();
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

  it('прикладывает скрин страницы и context, не блокируя команду', async () => {
    const sent: MudrecSelectionInput[] = [];
    render(
      <MudrecComposer
        quote='и поэто'
        book={{ title: 'Письма', author: 'RIPOL classic' }}
        location={{ cfi: 'epubcfi(/6/10)', chapter: '', page: 5, percent: 1.4 }}
        source='menu'
        onClose={() => {}}
        gather={() => ({
          quote: 'и поэтому',
          context: { chapter: 'Письмо 12', before: 'до', after: 'после' },
        })}
        capturePage={async () => ({
          mime: 'image/jpeg',
          data: 'abc',
          width: 20,
          height: 10,
          kind: 'page',
          alt: 'страница',
        })}
        onSubmit={async (input) => {
          sent.push(input);
          return { ok: true };
        }}
      />,
    );
    fireEvent.click(screen.getByTestId('mudrec-attach-page'));
    fireEvent.click(screen.getAllByTestId('mudrec-command')[0]!);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.quote).toBe('и поэтому');
    expect(sent[0]?.context?.chapter).toBe('Письмо 12');
    expect(sent[0]?.image?.kind).toBe('page');
    expect(sent[0]?.location.chapter).toBe('Письмо 12');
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
      if (!selection) throw new Error('нет выделения');
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    node = walker.nextNode();
  }
  throw new Error(`в карточке нет «${snippet}»`);
};

describe('текст карточки выделяется и открывает то же меню', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.mocked(writeTextToClipboard).mockClear();
    useMudrecStore.setState({
      entries: [],
      relayUrl: RELAY,
      hydrated: false,
      relayUnreachable: false,
    });
  });

  it('цитата и ответ доступны для выделения и контекстного меню', () => {
    const css = readFileSync(resolve(__dirname, '../../mudrec/ui/mudrec.css'), 'utf8');
    expect(css).toMatch(/\.mudrec-selectable\s*\{[^}]*user-select:\s*text/);
    expect(css).not.toMatch(/\.mudrec-(quote|answer|selectable)[^{]*\{[^}]*user-select:\s*none/);

    const entry: MudrecEntry = {
      request: buildRequest(selection(), { now: fixedNow, requestId: fixedId }),
      status: 'answered',
      delivery: 'sent',
      answer: 'Мысль рождается в ответе.',
    };
    render(
      <div className='select-none'>
        <MudrecEntryList entries={[entry]} />
      </div>,
    );
    const quote = document.querySelector('.mudrec-quote');
    const answer = document.querySelector('.mudrec-answer');
    expect(quote?.classList.contains('mudrec-selectable')).toBe(true);
    expect(answer?.classList.contains('mudrec-selectable')).toBe(true);
    expect(quote?.getAttribute('data-mudrec-selectable')).toBe('');
    expect(answer?.getAttribute('data-mudrec-selectable')).toBe('');
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    answer?.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(false);
  });

  it('выделение внутри ответа читается как цитата этой карточки', () => {
    const entry: MudrecEntry = {
      request: buildRequest(selection(), { now: fixedNow, requestId: fixedId }),
      status: 'answered',
      delivery: 'sent',
      answer: 'Мысль рождается в ответе.',
    };
    render(<MudrecEntryList entries={[entry]} />);
    const answer = document.querySelector('.mudrec-answer p');
    expect(answer).toBeTruthy();
    selectInside(answer!, 'Мысль');
    expect(copyBelongsToMudrecCard(window.getSelection())).toBe(true);
    expect(readMudrecCardSelection()).toEqual({
      requestId: entry.request.request_id,
      text: 'Мысль',
    });
  });

  it('меню по выделению шлёт фрагмент в реле и ставит новую карточку', async () => {
    const relay = createMockRelay();
    const parent = buildRequest(selection(), { now: fixedNow, requestId: fixedId });
    const entry: MudrecEntry = {
      request: parent,
      status: 'answered',
      delivery: 'sent',
      answer: 'Мысль рождается в ответе наставника.',
    };
    useMudrecStore.setState({
      entries: [entry],
      relayUrl: RELAY,
      hydrated: true,
      relayUnreachable: false,
    });
    vi.stubGlobal('fetch', relay.fetch);
    render(<MudrecPanel />);

    const answer = document.querySelector('.mudrec-answer p');
    expect(answer?.textContent).toBe('Мысль рождается в ответе наставника.');
    selectInside(answer!, 'Мысль рождается');
    fireEvent.pointerUp(answer!, { button: 0 });

    expect(await screen.findByTestId('mudrec-composer')).toBeTruthy();
    expect(screen.getAllByTestId('mudrec-command')).toHaveLength(MUDREC_COMMANDS.length);
    expect(screen.getByRole('button', { name: 'Копировать' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Закрыть' })).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Моя мысль, если есть'), {
      target: { value: 'из ответа' },
    });
    fireEvent.change(screen.getByPlaceholderText('Теги через запятую'), {
      target: { value: 'разбор' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Копировать' }));
    await waitFor(() => expect(writeTextToClipboard).toHaveBeenCalledWith('Мысль рождается'));

    fireEvent.keyDown(window, { key: '2' });
    await waitFor(() => expect(relay.requests).toHaveLength(1));
    expect(relay.requests[0]).toMatchObject({
      command: 'Разобрать и углубиться',
      quote: 'Мысль рождается',
      thought: 'из ответа',
      tags: [MUDREC_ANSWER_TAG, 'разбор'],
      book: parent.book,
      location: parent.location,
      source: 'mentor-answer',
      origin: { command: parent.command, quote: parent.quote },
    });
    expect(screen.getAllByTestId('mudrec-entry')).toHaveLength(2);
  });

  it('«В дневник» из карточки уходит в реле с пометкой фрагмента ответа', async () => {
    const relay = createMockRelay();
    const parent = buildRequest(selection('deepen'), { now: fixedNow, requestId: fixedId });
    useMudrecStore.setState({
      entries: [
        {
          request: parent,
          status: 'diary',
          delivery: 'sent',
          answer: 'Легло в дневник и ещё одна мысль.',
        },
      ],
      relayUrl: RELAY,
      hydrated: true,
      relayUnreachable: false,
    });
    vi.stubGlobal('fetch', relay.fetch);
    render(<MudrecPanel />);
    const quote = document.querySelector('.mudrec-quote');
    expect(quote).toBeTruthy();
    selectInside(quote!, 'Человек');
    fireEvent.pointerUp(quote!, { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'В дневник' }));
    await waitFor(() => expect(relay.requests[0]?.command).toBe('В дневник'));
    expect(relay.requests[0]).toMatchObject({
      quote: 'Человек',
      source: 'mentor-answer',
      tags: [MUDREC_ANSWER_TAG],
      book: parent.book,
      location: parent.location,
      origin: { command: parent.command, quote: parent.quote },
    });
  });

  it('Esc закрывает меню карточки и не отправляет запрос', async () => {
    const relay = createMockRelay();
    const parent = buildRequest(selection(), { now: fixedNow, requestId: fixedId });
    useMudrecStore.setState({
      entries: [
        { request: parent, status: 'answered', delivery: 'sent', answer: 'Короткий ответ.' },
      ],
      relayUrl: RELAY,
      hydrated: true,
      relayUnreachable: false,
    });
    vi.stubGlobal('fetch', relay.fetch);
    render(<MudrecPanel />);
    const answer = document.querySelector('.mudrec-answer p');
    selectInside(answer!, 'Короткий');
    fireEvent.pointerUp(answer!, { button: 0 });
    expect(await screen.findByTestId('mudrec-composer')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('mudrec-composer')).toBeNull());
    expect(relay.requests).toHaveLength(0);
  });

  it('история сохраняет source и origin для повторной отправки', () => {
    const request = buildRequest(
      {
        ...selection('diary'),
        origin: { command: 'Спор с автором', quote: 'исходная цитата' },
      },
      { now: fixedNow, requestId: fixedId },
    );
    saveEntries([{ request, status: 'pending', delivery: 'queued' }]);
    expect(loadEntries()[0]?.request).toMatchObject({
      source: 'mentor-answer',
      origin: { command: 'Спор с автором', quote: 'исходная цитата' },
      tags: [MUDREC_ANSWER_TAG, 'мера', 'софист'],
    });
  });
});

const commandReply =
  (body: unknown, status = 200): RelayFetch =>
  async (_url, init) => {
    if (init?.method === 'POST') {
      return { ok: status >= 200 && status < 300, status, json: async () => body };
    }
    return { ok: true, status: 200, json: async () => ({ answers: [] }) };
  };

const sendOptions = (fetchImpl: RelayFetch, onPending?: (entries: MudrecEntry[]) => void) => ({
  relayUrl: RELAY,
  entries: [] as MudrecEntry[],
  fetchImpl,
  now: fixedNow,
  requestId: fixedId,
  onPending,
});

describe('честный статус «В дневник»', () => {
  it('сопоставляет поле diary с карточкой и не считает пустое поле ошибкой', () => {
    expect(diaryWriteFromBody(null)).toEqual({ state: 'written' });
    expect(diaryWriteFromBody({ request_id: '1', status: 'pending' })).toEqual({
      state: 'written',
    });
    expect(diaryWriteFromBody({ diary: 'written' })).toEqual({ state: 'written' });
    expect(diaryWriteFromBody({ diary: 'queued' })).toEqual({ state: 'queued' });
    expect(
      diaryWriteFromBody({
        diary: 'error',
        diary_error: 'not_found',
        diary_path: 'D:\\notes\\day.docx',
        message: 'Не найден дневник: D:\\notes\\day.docx',
      }),
    ).toEqual({
      state: 'error',
      detail: 'Не найден дневник: D:\\notes\\day.docx',
      path: 'D:\\notes\\day.docx',
    });
    expect(diaryNotFoundToast('D:\\notes\\day.docx')).toBe(
      'Дневник не найден: D:\\notes\\day.docx',
    );
  });

  it('пока реле не ответило, карточка «Записываю…», а не «Записано в дневник»', async () => {
    let seen: string | undefined;
    const result = await enqueueAndSend(
      selection('diary'),
      sendOptions(
        async () => {
          expect(seen).toBe('writing');
          return {
            ok: true,
            status: 200,
            json: async () => ({ diary: 'written' }),
          };
        },
        (entries) => {
          seen = entries[0]?.diaryWrite?.state;
        },
      ),
    );
    expect(seen).toBe('writing');
    expect(result.entries[0]?.status).toBe('diary');
    expect(result.entries[0]?.diaryWrite).toEqual({ state: 'written' });
    expect(result.message).toBeUndefined();
  });

  it('старое реле без поля diary считается записью', async () => {
    const result = await enqueueAndSend(
      selection('diary'),
      sendOptions(commandReply({ request_id: fixedId(), status: 'pending' })),
    );
    expect(result.entries[0]?.diaryWrite).toEqual({ state: 'written' });
    expect(result.entries[0]?.status).toBe('diary');
  });

  it('queued, error и недоступное реле не рисуют «Записано в дневник»', async () => {
    const queued = await enqueueAndSend(
      selection('diary'),
      sendOptions(commandReply({ diary: 'queued' })),
    );
    expect(queued.entries[0]?.diaryWrite).toEqual({ state: 'queued' });
    expect(queued.entries[0]?.status).not.toBe('diary');
    expect(queued.message).toBeUndefined();

    const missing = await enqueueAndSend(
      selection('diary'),
      sendOptions(
        commandReply({
          diary: 'error',
          diary_error: 'not_found',
          diary_path: 'D:\\notes\\day.docx',
          message: 'Не найден дневник: D:\\notes\\day.docx',
        }),
      ),
    );
    expect(missing.entries[0]?.diaryWrite).toEqual({
      state: 'error',
      detail: 'Не найден дневник: D:\\notes\\day.docx',
      path: 'D:\\notes\\day.docx',
    });
    expect(missing.message).toBe('Дневник не найден: D:\\notes\\day.docx');

    const down = await enqueueAndSend(
      selection('diary'),
      sendOptions(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    expect(down.entries[0]?.diaryWrite).toEqual({ state: 'unreachable' });
    expect(down.entries[0]?.status).not.toBe('diary');

    const http = await enqueueAndSend(
      selection('diary'),
      sendOptions(commandReply({ error: 'no' }, 404)),
    );
    expect(http.entries[0]?.diaryWrite).toEqual({ state: 'unreachable' });
    expect(http.message).toBe(DIARY_UNREACHABLE_LABEL);

    const timed = await enqueueAndSend(selection('diary'), {
      ...sendOptions(() => new Promise<never>(() => {})),
      timeoutMs: 40,
    });
    expect(timed.entries[0]?.diaryWrite?.state).toBe('unreachable');
  });

  it('поздний ответ со статусом diary не затирает ошибку записи', () => {
    const request = buildRequest(selection('diary'), { now: fixedNow, requestId: fixedId });
    const entry: MudrecEntry = {
      request,
      status: 'error',
      delivery: 'sent',
      diaryWrite: { state: 'error', detail: 'Не найден дневник: D:\\notes\\day.docx' },
    };
    const next = applyAnswers(
      [entry],
      [{ request_id: request.request_id, status: 'diary', answer: 'Легло.' }],
    );
    expect(next[0]?.diaryWrite?.state).toBe('error');
    expect(next[0]?.status).toBe('error');
    expect(next[0]?.answer).toBeUndefined();
  });

  it('рисует бейджи записи, очередь и «Записываю…»', () => {
    const request = buildRequest(selection('diary'), { now: fixedNow, requestId: fixedId });
    const card = (patch: Partial<MudrecEntry>): MudrecEntry => ({
      request,
      status: 'pending',
      delivery: 'sent',
      ...patch,
    });
    const { rerender } = render(
      <MudrecEntryList
        entries={[card({ delivery: 'queued', diaryWrite: { state: 'writing' } })]}
      />,
    );
    expect(screen.getByText(DIARY_WRITING_LABEL)).toBeTruthy();
    expect(screen.queryByText(STATUS_LABEL.diary)).toBeNull();

    rerender(
      <MudrecEntryList entries={[card({ status: 'diary', diaryWrite: { state: 'written' } })]} />,
    );
    expect(screen.getByText(STATUS_LABEL.diary)).toBeTruthy();

    rerender(<MudrecEntryList entries={[card({ diaryWrite: { state: 'queued' } })]} />);
    expect(screen.getByText(DIARY_QUEUED_LABEL)).toBeTruthy();
    expect(screen.queryByText(STATUS_LABEL.diary)).toBeNull();

    rerender(
      <MudrecEntryList
        entries={[
          card({
            status: 'error',
            diaryWrite: {
              state: 'error',
              detail: 'Не найден дневник: D:\\notes\\day.docx',
              path: 'D:\\notes\\day.docx',
            },
          }),
        ]}
      />,
    );
    expect(screen.getByText(DIARY_ERROR_LABEL)).toBeTruthy();
    expect(screen.getByText('Не найден дневник: D:\\notes\\day.docx')).toBeTruthy();
    expect(screen.queryByText(STATUS_LABEL.error)).toBeNull();

    rerender(<MudrecEntryList entries={[card({ diaryWrite: { state: 'unreachable' } })]} />);
    expect(screen.getByText(DIARY_UNREACHABLE_LABEL)).toBeTruthy();
  });

  it('показывает уведомление «Дневник не найден» с путём', async () => {
    const toasts: Array<{ message?: string }> = [];
    const onToast = (event: CustomEvent<{ message?: string }>) => {
      toasts.push(event.detail);
    };
    eventDispatcher.on('toast', onToast);
    useMudrecStore.setState({
      entries: [],
      relayUrl: RELAY,
      hydrated: true,
      relayUnreachable: false,
    });
    vi.stubGlobal(
      'fetch',
      commandReply({
        diary: 'error',
        diary_error: 'not_found',
        diary_path: 'D:\\notes\\day.docx',
        message: 'Не найден дневник: D:\\notes\\day.docx',
      }),
    );
    render(
      <MudrecComposer
        quote='Цитата'
        book={{ title: 'Книга', author: 'Автор' }}
        location={{ cfi: '', chapter: '', page: null, percent: null }}
        source='menu'
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'В дневник' }));
    await waitFor(() =>
      expect(toasts.map((item) => item.message)).toContain(
        'Дневник не найден: D:\\notes\\day.docx',
      ),
    );
    expect(useMudrecStore.getState().entries[0]?.diaryWrite).toMatchObject({
      state: 'error',
      path: 'D:\\notes\\day.docx',
    });
    eventDispatcher.off('toast', onToast);
    vi.unstubAllGlobals();
  });
});

describe('статус Мудреца', () => {
  it('мёртвое реле для команды Мудрецу показывает «Реле не запущено»', async () => {
    const result = await enqueueAndSend(
      selection(),
      sendOptions(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    expect(result.message).toBe(RELAY_DOWN_MESSAGE);
    expect(result.entries[0]?.delivery).toBe('queued');
    expect(result.entries[0]?.mentor?.state).toBe('relay_down');
    render(<MudrecEntryList entries={result.entries} />);
    expect(screen.getByText(MENTOR_RELAY_DOWN_LABEL)).toBeTruthy();
    expect(screen.queryByText(STATUS_LABEL.pending)).toBeNull();
  });

  it('без поля mentor остаётся прежним ожиданием', () => {
    expect(mentorFromBody({ status: 'pending' })).toBeNull();
    expect(mentorFromBody({ mentor: 'later' })).toBeNull();
  });

  it('сопоставляет sent, queued_offline и auth_error', async () => {
    const sent = await enqueueAndSend(selection(), sendOptions(commandReply({ mentor: 'sent' })));
    expect(sent.entries[0]?.mentor?.state).toBe('sent');
    expect(sent.entries[0]?.status).toBe('pending');
    expect(sent.entries[0]?.mentor?.sentAt).toBe('2026-12-04T20:00:00.000Z');
    expect(sent.message).toBeUndefined();

    const offline = await enqueueAndSend(
      selection(),
      sendOptions(
        commandReply({
          mentor: 'queued_offline',
          next_retry_at: '2026-12-05T21:30:00.000Z',
          message: 'модель спит',
        }),
      ),
    );
    expect(offline.entries[0]?.mentor).toMatchObject({
      state: 'queued_offline',
      nextRetryAt: '2026-12-05T21:30:00.000Z',
      message: 'модель спит',
    });
    expect(offline.message).toBeUndefined();

    const auth = await enqueueAndSend(
      selection(),
      sendOptions(commandReply({ mentor: 'auth_error', message: 'ключ протух' })),
    );
    expect(auth.entries[0]?.status).toBe('error');
    expect(auth.entries[0]?.error).toBe(MENTOR_AUTH_LABEL);
    expect(auth.message).toBe(MENTOR_AUTH_LABEL);
  });

  it('опрашивает /status раз в 30 секунд и обновляет queued_offline', async () => {
    const request = buildRequest(selection(), { now: fixedNow, requestId: fixedId });
    const checkedAt = Date.parse('2026-12-05T21:00:00.000Z');
    const entry: MudrecEntry = {
      request,
      status: 'pending',
      delivery: 'sent',
      mentor: {
        state: 'queued_offline',
        nextRetryAt: '2026-12-05T21:30:00.000Z',
        checkedAt,
      },
    };
    const calls: string[] = [];
    const fetchImpl: RelayFetch = async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ mentor: 'sent' }),
      };
    };
    expect(MENTOR_STATUS_POLL_MS).toBe(30 * 1000);
    const early = await pullMentorStatus(
      [entry],
      RELAY,
      fetchImpl,
      checkedAt + MENTOR_STATUS_POLL_MS - 1,
    );
    expect(calls).toHaveLength(0);
    expect(early[0]?.mentor?.state).toBe('queued_offline');

    const due = await pullMentorStatus(
      [entry],
      RELAY,
      fetchImpl,
      checkedAt + MENTOR_STATUS_POLL_MS,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/status?');
    expect(calls[0]).toContain(`id=${request.request_id}`);
    expect(due[0]?.mentor?.state).toBe('sent');
    expect(due[0]?.status).toBe('pending');

    const answered = await pullMentorStatus(
      [entry],
      RELAY,
      async () => ({
        ok: true,
        status: 200,
        json: async () => ({ mentor: 'answered', answer: 'Короткий ответ.' }),
      }),
      checkedAt + MENTOR_STATUS_POLL_MS,
    );
    expect(answered[0]).toMatchObject({ status: 'answered', answer: 'Короткий ответ.' });
  });

  it('если /status не отвечает, карточка говорит, что реле не запущено', async () => {
    const request = buildRequest(selection(), { now: fixedNow, requestId: fixedId });
    const entry: MudrecEntry = {
      request,
      status: 'pending',
      delivery: 'sent',
      mentor: { state: 'queued_offline', checkedAt: 0 },
    };
    const failed = await pullMentorStatus(
      [entry],
      RELAY,
      () => Promise.reject(new TypeError('Failed to fetch')),
      60_000,
    );
    expect(failed[0]?.mentor?.state).toBe('queued_offline');
    expect(failed[0]?.mentor?.relayDown).toBe(true);
    render(<MudrecEntryList entries={failed} now={60_000} />);
    expect(screen.getByText(MENTOR_RELAY_DOWN_LABEL)).toBeTruthy();
    expect(screen.queryByText(MENTOR_QUEUED_TEXT, { exact: false })).toBeNull();
  });

  it('показывает очередь, ключ, долгое ожидание и обрыв уже после sent', () => {
    const request = buildRequest(selection(), { now: fixedNow, requestId: fixedId });
    const sentAt = '2026-12-05T20:00:00.000Z';
    const base = (patch: Partial<MudrecEntry>): MudrecEntry => ({
      request,
      status: 'pending',
      delivery: 'sent',
      ...patch,
    });
    expect(formatRetryClock('2026-12-05T21:30:00.000Z')).toBe('5 декабря, 21:30 UTC');
    const { rerender } = render(
      <MudrecEntryList
        entries={[
          base({
            mentor: {
              state: 'queued_offline',
              nextRetryAt: '2026-12-05T21:30:00.000Z',
            },
          }),
        ]}
      />,
    );
    expect(screen.getByText(MENTOR_QUEUED_TEXT, { exact: false })).toBeTruthy();
    expect(screen.getByText('5 декабря, 21:30 UTC', { exact: false })).toBeTruthy();

    rerender(
      <MudrecEntryList
        entries={[
          base({
            status: 'error',
            error: MENTOR_AUTH_LABEL,
            mentor: { state: 'auth_error' },
          }),
        ]}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(MENTOR_AUTH_LABEL);
    expect(alert.className).toContain('mudrec-error');
    expect(screen.queryByText(STATUS_LABEL.error)).toBeNull();

    const sent = base({ mentor: { state: 'sent', sentAt } });
    rerender(
      <MudrecEntryList entries={[sent]} now={Date.parse(sentAt) + MENTOR_SLOW_AFTER_MS - 1} />,
    );
    expect(screen.getByText(STATUS_LABEL.pending)).toBeTruthy();
    rerender(<MudrecEntryList entries={[sent]} now={Date.parse(sentAt) + MENTOR_SLOW_AFTER_MS} />);
    expect(screen.getByText(MENTOR_SLOW_TEXT)).toBeTruthy();
    expect(screen.queryByText(ANSWER_LATE_MESSAGE)).toBeNull();

    rerender(<MudrecEntryList entries={[sent]} now={Date.parse(sentAt)} relayUnreachable />);
    expect(screen.getByText(MENTOR_RELAY_DOWN_LABEL)).toBeTruthy();
    expect(screen.queryByText(RELAY_UNREACHABLE_MESSAGE)).toBeNull();
  });

  it('сохраняет diary и mentor в истории и забывает незавершённую запись', () => {
    localStorage.clear();
    const request = buildRequest(selection('diary'), { now: fixedNow, requestId: fixedId });
    saveEntries([
      {
        request,
        status: 'error',
        delivery: 'sent',
        diaryWrite: { state: 'error', detail: 'нет файла', path: 'D:\\notes\\day.docx' },
      },
    ]);
    expect(loadEntries()[0]?.diaryWrite).toEqual({
      state: 'error',
      detail: 'нет файла',
      path: 'D:\\notes\\day.docx',
    });
    saveEntries([
      {
        request,
        status: 'pending',
        delivery: 'queued',
        diaryWrite: { state: 'writing' },
        mentor: {
          state: 'queued_offline',
          nextRetryAt: '2026-12-05T21:30:00.000Z',
          sentAt: request.created_at,
        },
      },
    ]);
    const loaded = loadEntries()[0];
    expect(loaded?.diaryWrite).toBeUndefined();
    expect(loaded?.mentor).toMatchObject({
      state: 'queued_offline',
      nextRetryAt: '2026-12-05T21:30:00.000Z',
    });
  });
});
