'use client';

import React, { useEffect, useRef, useState } from 'react';

import './mudrec.css';

import { eventDispatcher } from '@/utils/event';
import { MUDREC_COMMANDS, type MudrecCommandId } from '../commands';
import { encodeBlob } from '../image';
import { parseTags } from '../payload';
import { useMudrecStore } from '../store';
import type {
  MudrecAnswerOrigin,
  MudrecBookRef,
  MudrecContext,
  MudrecImage,
  MudrecLocation,
  MudrecSelectionInput,
} from '../types';

export interface MudrecFigure {
  alt: string;
  getImage?: () => Promise<Blob>;
  image?: MudrecImage;
}

export interface MudrecComposerProps {
  quote: string;
  range?: Range | null;
  book: MudrecBookRef;
  location: MudrecLocation;
  source: 'menu' | 'palette' | 'card';
  /** Родительская карточка, если цитата взята из её ответа. */
  origin?: MudrecAnswerOrigin;
  onClose: () => void;
  onSubmit?: (input: MudrecSelectionInput) => Promise<{ ok: boolean; message?: string }>;
  gather?: () => { quote?: string; context?: MudrecContext };
  capturePage?: () => Promise<MudrecImage | undefined>;
  figure?: MudrecFigure | null;
  /** Копирует текущую цитату. В меню книги пункт не нужен — там своя кнопка. */
  onCopy?: () => void | Promise<void>;
}

const COMMAND_DIGIT_COUNT = Math.min(MUDREC_COMMANDS.length, 9);

const commandForDigit = (key: string | undefined) => {
  if (!key || key.length !== 1) return undefined;
  const index = Number(key) - 1;
  if (!Number.isInteger(index) || index < 0 || index >= COMMAND_DIGIT_COUNT) return undefined;
  return MUDREC_COMMANDS[index];
};

const MudrecComposer: React.FC<MudrecComposerProps> = ({
  quote,
  range,
  book,
  location,
  source,
  origin,
  onClose,
  onSubmit,
  gather,
  capturePage,
  figure,
  onCopy,
}) => {
  const submitStore = useMudrecStore((state) => state.submit);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [thought, setThought] = useState('');
  const [tags, setTags] = useState('');
  const [sending, setSending] = useState(false);
  const [attachPage, setAttachPage] = useState(false);
  const [activeId, setActiveId] = useState<MudrecCommandId | null>(null);
  const thoughtRef = useRef(thought);
  const tagsRef = useRef(tags);
  const attachRef = useRef(attachPage);
  const quoteRef = useRef(quote);
  const originRef = useRef(origin);
  const bookRef = useRef(book);
  const locationRef = useRef(location);
  const gatherRef = useRef(gather);
  const captureRef = useRef(capturePage);
  const figureRef = useRef(figure);
  thoughtRef.current = thought;
  tagsRef.current = tags;
  attachRef.current = attachPage;
  quoteRef.current = quote;
  originRef.current = origin;
  bookRef.current = book;
  locationRef.current = location;
  gatherRef.current = gather;
  captureRef.current = capturePage;
  figureRef.current = figure;

  const send = async (command: MudrecCommandId) => {
    if (sending) return;
    setSending(true);
    let prepared: { quote?: string; context?: MudrecContext } = {};
    try {
      prepared = gatherRef.current?.() ?? {};
    } catch {
      prepared = {};
    }
    const asked = figureRef.current;
    let image = asked?.image;
    try {
      if (!image && asked?.getImage) {
        image = await encodeBlob(await asked.getImage(), 'figure', asked.alt);
      }
    } catch {
      // Файл картинки не обязателен: команда уйдёт без него.
    }
    if (attachRef.current) {
      try {
        const page = await captureRef.current?.();
        if (page) image = page;
      } catch {
        // Скрин не обязателен: запрос уйдёт без него.
      }
    }
    const here = locationRef.current;
    const input: MudrecSelectionInput = {
      command,
      quote: (prepared.quote ?? quoteRef.current).trim(),
      thought: thoughtRef.current,
      tags: parseTags(tagsRef.current),
      book: bookRef.current,
      location: {
        ...here,
        chapter: here.chapter || prepared.context?.chapter || '',
      },
      ...(prepared.context ? { context: prepared.context } : {}),
      ...(image ? { image } : {}),
      ...(originRef.current ? { origin: originRef.current } : {}),
    };
    try {
      const result = await (onSubmit ?? submitStore)(input);
      if (result.message) {
        eventDispatcher.dispatch('toast', {
          type: 'warning',
          message: result.message,
          timeout: 4000,
        });
      }
      onClose();
    } catch (error) {
      eventDispatcher.dispatch('toast', {
        type: 'warning',
        message: error instanceof Error ? error.message : 'Не удалось отправить',
        timeout: 4000,
      });
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    dialogRef.current?.focus();
    const styleText = `
      ::selection, ::-moz-selection { background: rgba(255, 208, 80, 0.78) !important; color: #2c2418 !important; }
      ::highlight(mudrec) { background-color: rgba(255, 208, 80, 0.72); color: #2c2418; }
    `;
    const marks: HTMLStyleElement[] = [];
    const paint = (root: Document | ShadowRoot | null | undefined) => {
      if (!root) return;
      const owner = root instanceof Document ? root : root.ownerDocument;
      if (!owner || root.querySelector('style[data-mudrec-selection]')) return;
      const style = owner.createElement('style');
      style.setAttribute('data-mudrec-selection', '');
      style.textContent = styleText;
      const parent =
        root instanceof Document ? root.head || root.documentElement || root.body : root;
      parent?.appendChild(style);
      marks.push(style);
      root.querySelectorAll('*').forEach((node) => {
        if (node.shadowRoot) paint(node.shadowRoot);
      });
    };
    const markSelection = (doc: Document, live: Range) => {
      const view = doc.defaultView as
        | (Window & {
            Highlight?: new (...ranges: Range[]) => unknown;
            CSS?: { highlights?: { set: (name: string, highlight: unknown) => void } };
          })
        | null;
      if (!view?.Highlight || !view.CSS?.highlights || live.collapsed) return;
      const root = live.startContainer.getRootNode();
      if (root instanceof ShadowRoot) paint(root);
      view.CSS.highlights.set('mudrec', new view.Highlight(live));
    };
    paint(document);
    for (const frame of document.querySelectorAll('iframe')) {
      try {
        paint(frame.contentDocument);
      } catch {
        // Чужой фрейм не красим.
      }
    }
    const owner = range?.startContainer.ownerDocument;
    if (range && owner) {
      try {
        paint(owner);
        markSelection(owner, range);
      } catch {
        // Выделение уже снято.
      }
    }
    return () => {
      for (const style of marks) style.remove();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      const target = event.target as HTMLElement | null;
      const typing =
        !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
      const command = commandForDigit(event.key);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      void send(command.id);
    };
    const onIframe = (event: CustomEvent) => {
      const key = (event.detail as { event?: KeyboardEvent } | undefined)?.event?.key;
      if (key === 'Escape') {
        onClose();
        return true;
      }
      const command = commandForDigit(key);
      if (command) {
        void send(command.id);
        return true;
      }
      return false;
    };
    window.addEventListener('keydown', onKey, true);
    eventDispatcher.onSync('iframe-shortcut-keydown', onIframe);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      eventDispatcher.offSync('iframe-shortcut-keydown', onIframe);
    };
    // send читает актуальные thought/tags через ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, sending]);

  const keepSelection = (event: React.MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('input, textarea, [contenteditable="true"]')) return;
    // Клик по меню в том же документе, что и карточка, иначе снимает выделение.
    event.preventDefault();
  };

  return (
    <div
      ref={dialogRef}
      role='dialog'
      aria-modal='false'
      aria-label='Мудрец'
      tabIndex={-1}
      data-testid='mudrec-composer'
      data-source={source}
      onMouseDown={keepSelection}
      className='mudrec-menu fixed end-6 top-24 z-[80] flex max-h-[min(640px,calc(100vh-8rem))] flex-col overflow-hidden outline-none'
    >
      <h2 className='mudrec-kicker'>Мудрец</h2>
      <p className='mudrec-hint'>
        {source === 'palette' ? 'Палитра · Ctrl+Shift+K' : 'По выделению'}
      </p>
      <div className='min-h-0 overflow-y-auto'>
        {MUDREC_COMMANDS.map((command) => (
          <button
            key={command.id}
            type='button'
            data-testid='mudrec-command'
            data-command-id={command.id}
            data-active={activeId === command.id ? 'true' : 'false'}
            disabled={sending}
            className='mudrec-cmd'
            onMouseEnter={() => setActiveId(command.id)}
            onFocus={() => setActiveId(command.id)}
            onClick={() => void send(command.id)}
          >
            {command.id === 'about_me' && (
              <span className='mudrec-cmd-icon' aria-hidden>
                ♥
              </span>
            )}
            {command.label}
          </button>
        ))}
        {figure && <p className='mudrec-hint'>К запросу приложено изображение</p>}
        <label className='mudrec-attach'>
          <input
            type='checkbox'
            checked={attachPage}
            data-testid='mudrec-attach-page'
            aria-label='Приложить скрин страницы'
            onChange={(event) => setAttachPage(event.target.checked)}
          />
          Приложить скрин страницы
        </label>
        <div className='mudrec-fields'>
          <textarea
            value={thought}
            onChange={(event) => setThought(event.target.value)}
            rows={2}
            className='mudrec-field'
            placeholder='Моя мысль, если есть'
            aria-label='Моя мысль'
          />
          <input
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            className='mudrec-field'
            placeholder='Теги через запятую'
            aria-label='Теги'
          />
        </div>
        <p className='mudrec-hint'>Цифры 1–{COMMAND_DIGIT_COUNT} выбирают команду</p>
        <div className='mudrec-actions'>
          {onCopy && (
            <button
              type='button'
              className='mudrec-close'
              data-testid='mudrec-copy'
              onClick={() => void onCopy()}
            >
              Копировать
            </button>
          )}
          <button type='button' aria-label='Закрыть' className='mudrec-close' onClick={onClose}>
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
};

export default MudrecComposer;
