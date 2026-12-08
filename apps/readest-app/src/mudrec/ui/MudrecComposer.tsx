'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

import './mudrec.css';

import { eventDispatcher } from '@/utils/event';
import { MUDREC_COMMANDS, type MudrecCommandId } from '../commands';
import { placeMudrecMenu, selectionBoxFromRange, type MudrecBox } from '../placeMenu';
import { stitchQuotes } from '../quoteJoin';
import { clearHeldQuote, getHeldQuote, holdQuote, mergeHeldContext } from '../quoteHold';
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
  /** Прямоугольник выделения в координатах окна. Иначе берётся из range. */
  anchor?: MudrecBox | null;
  book: MudrecBookRef;
  /** Ключ открытой книги. Смена книги сбрасывает начало цитаты. */
  bookKey?: string;
  /** Уже сохранённые куски. Новый quote приклеивается к ним. */
  priorPieces?: string[];
  location: MudrecLocation;
  source: 'menu' | 'palette' | 'card' | 'notebook';
  /** Уже написанная мысль: текст блокнота. В меню выделения поле пустое. */
  initialThought?: string;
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
  anchor,
  book,
  bookKey,
  priorPieces,
  location,
  source,
  origin,
  onClose,
  onSubmit,
  gather,
  capturePage,
  figure,
  onCopy,
  initialThought = '',
}) => {
  const submitStore = useMudrecStore((state) => state.submit);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null);
  const shownQuote = priorPieces?.length ? stitchQuotes([...priorPieces, quote]) : quote;
  const [quoteDraft, setQuoteDraft] = useState(shownQuote);
  const [editingQuote, setEditingQuote] = useState(false);
  const quoteEdited = useRef(false);
  const [thought, setThought] = useState(initialThought);
  const [tags, setTags] = useState('');
  const [sending, setSending] = useState(false);
  const [attachPage, setAttachPage] = useState(false);
  const [citeBook, setCiteBook] = useState(true);
  const [activeId, setActiveId] = useState<MudrecCommandId | null>(null);
  const thoughtRef = useRef(thought);
  const tagsRef = useRef(tags);
  const attachRef = useRef(attachPage);
  const citeBookRef = useRef(citeBook);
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
  citeBookRef.current = citeBook;
  quoteRef.current = quoteDraft;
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
    const repaired = (prepared.quote ?? quoteRef.current).trim();
    const auto = priorPieces?.length ? stitchQuotes([...priorPieces, repaired]) : repaired;
    const quoteText = (quoteEdited.current ? quoteRef.current : auto).trim();
    const held = getHeldQuote();
    const context = priorPieces?.length
      ? mergeHeldContext(held?.context, prepared.context, quoteText)
      : prepared.context;
    const input: MudrecSelectionInput = {
      command,
      quote: quoteText,
      thought: thoughtRef.current,
      tags: parseTags(tagsRef.current),
      book: bookRef.current,
      location: {
        ...here,
        chapter: here.chapter || prepared.context?.chapter || '',
      },
      ...(context ? { context } : {}),
      ...(image ? { image } : {}),
      ...(originRef.current ? { origin: originRef.current } : {}),
      ...(source === 'notebook' && !citeBookRef.current ? { citeBook: false as const } : {}),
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
      clearHeldQuote();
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

  const continueQuote = () => {
    const text = quoteRef.current.trim();
    if (!text) return;
    let gathered: { context?: MudrecContext } = {};
    try {
      gathered = gatherRef.current?.() ?? {};
    } catch {
      gathered = {};
    }
    const existing = getHeldQuote();
    holdQuote({
      bookKey,
      title: bookRef.current.title,
      author: bookRef.current.author,
      pieces: [text],
      location: locationRef.current,
      context: mergeHeldContext(existing?.context, gathered.context, text),
      origin: originRef.current ?? existing?.origin,
      book: bookRef.current,
    });
    onClose();
  };

  useEffect(() => {
    if (!quoteEdited.current) setQuoteDraft(shownQuote);
  }, [shownQuote]);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    const box = anchor ?? (range ? selectionBoxFromRange(range) : null);
    if (!el || !box) {
      setPlaced(null);
      return;
    }
    const size = el.getBoundingClientRect();
    setPlaced(
      placeMudrecMenu(
        box,
        { width: size.width || 280, height: size.height || 360 },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [anchor, range]);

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
      if (event.key === 'c' || event.key === 'C' || event.key === 'с' || event.key === 'С') {
        event.preventDefault();
        event.stopPropagation();
        continueQuote();
        return;
      }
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
      if (key === 'c' || key === 'C' || key === 'с' || key === 'С') {
        continueQuote();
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
      className={`mudrec-menu z-[80] flex max-h-[min(640px,calc(100vh-8rem))] flex-col overflow-hidden outline-none ${placed ? 'mudrec-menu-anchored' : 'fixed end-6 top-24'}`}
      style={placed ? { left: placed.left, top: placed.top } : undefined}
    >
      <h2 className='mudrec-kicker'>Мудрец</h2>
      <p className='mudrec-hint'>
        {source === 'palette'
          ? 'Палитра · Ctrl+Shift+K'
          : source === 'notebook'
            ? 'Из блокнота'
            : 'По выделению'}
      </p>
      {source === 'notebook' && (
        <label className='mudrec-attach'>
          <input
            type='checkbox'
            checked={citeBook}
            data-testid='mudrec-cite-book'
            aria-label='Указывать книгу в дневнике'
            onChange={(event) => setCiteBook(event.target.checked)}
          />
          Указывать книгу в дневнике
        </label>
      )}
      <div className='min-h-0 overflow-y-auto'>
        {(shownQuote.trim() || quoteDraft.trim()) && (
          <div className='mudrec-quote-box'>
            {editingQuote ? (
              <textarea
                className='mudrec-field mudrec-quote-edit'
                data-testid='mudrec-quote-edit'
                aria-label='Цитата'
                rows={4}
                value={quoteDraft}
                onChange={(event) => {
                  quoteEdited.current = true;
                  setQuoteDraft(event.target.value);
                }}
              />
            ) : (
              <button
                type='button'
                className='mudrec-quote-preview'
                data-testid='mudrec-quote-preview'
                title='Нажмите, чтобы поправить цитату перед отправкой'
                onClick={() => setEditingQuote(true)}
              >
                <span>{quoteDraft}</span>
                <span className='mudrec-pencil' aria-hidden>
                  ✎
                </span>
              </button>
            )}
            <p className='mudrec-hint'>
              Нажмите на цитату, чтобы поправить. В поле цифры 1–9 команду не запускают.
            </p>
            <button
              type='button'
              className='mudrec-continue'
              data-testid='mudrec-continue'
              title='Кусок оборвался на следующей странице. Клавиша C'
              onClick={continueQuote}
            >
              Цитата продолжается →
            </button>
            <p className='mudrec-hint'>
              Клавиша C — запомнить кусок и выделить продолжение на следующей странице.
            </p>
          </div>
        )}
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
