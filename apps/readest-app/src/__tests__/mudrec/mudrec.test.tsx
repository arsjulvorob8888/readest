import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { postCommand } from '@/mudrec/client';
import { MUDREC_COMMANDS } from '@/mudrec/commands';
import { RELAY_DOWN_MESSAGE, STATUS_LABEL } from '@/mudrec/messages';
import { SafeMarkdown } from '@/mudrec/markdown';
import { buildRequest, parseTags } from '@/mudrec/payload';
import { applyAnswers, enqueueAndSend, retryQueued } from '@/mudrec/queue';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { normalizeRelayUrl, relayEndpoint } from '@/mudrec/relayUrl';
import { DEFAULT_RELAY_URL } from '@/mudrec/messages';
import type { MudrecEntry, MudrecSelectionInput } from '@/mudrec/types';
import MudrecComposer from '@/mudrec/ui/MudrecComposer';
import { MudrecEntryList } from '@/mudrec/ui/MudrecEntryList';
import { loadShortcuts } from '@/helpers/shortcuts';
import { createMockRelay } from './mockRelay';

const fixedNow = () => new Date('2026-12-04T20:00:00.000Z');
const fixedId = () => '11111111-1111-4111-8111-111111111111';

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
    render(<MudrecEntryList entries={[pending, answered]} />);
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
