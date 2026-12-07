'use client';

import React, { useEffect, useMemo, useState } from 'react';

import { loadDeletedIds, loadSynthesisCounts } from '../storage';
import {
  SYNTHESIS_MODES,
  pickPartner,
  suggestDailyPair,
  type Rng,
  type SynthesisCandidate,
} from '../synthesisPick';
import type { MudrecEntry, MudrecSelectionInput, SynthesisMode } from '../types';

const toCandidate = (entry: MudrecEntry, counts: Record<string, number>): SynthesisCandidate => ({
  id: entry.request.request_id,
  quote: entry.request.quote,
  thought: entry.request.thought,
  answer: entry.answer ?? '',
  command: entry.request.command,
  tags: entry.request.tags,
  bookTitle: entry.request.book.title,
  createdAt: entry.request.created_at,
  synthesisCount: counts[entry.request.request_id] ?? 0,
});

interface PairState {
  mode: SynthesisMode;
  anchorId: string | null;
  partnerId: string | null;
}

const openPair = (
  entries: MudrecEntry[],
  initialAnchorId: string | null | undefined,
  rng: Rng,
): PairState => {
  const counts = loadSynthesisCounts();
  const deleted = new Set(loadDeletedIds());
  const pool = entries
    .filter((entry) => !deleted.has(entry.request.request_id))
    .map((entry) => toCandidate(entry, counts));
  const named = initialAnchorId ? pool.find((card) => card.id === initialAnchorId) : undefined;
  if (named) {
    const first: 'far' | 'opposite' = rng() < 0.5 ? 'far' : 'opposite';
    const second: 'far' | 'opposite' = first === 'far' ? 'opposite' : 'far';
    const firstPartner = pickPartner(first, named, pool, rng, deleted);
    if (firstPartner) return { mode: first, anchorId: named.id, partnerId: firstPartner.id };
    const secondPartner = pickPartner(second, named, pool, rng, deleted);
    if (secondPartner) return { mode: second, anchorId: named.id, partnerId: secondPartner.id };
    return { mode: 'continue', anchorId: named.id, partnerId: null };
  }
  const daily = suggestDailyPair(pool, rng, deleted);
  if (daily) return { mode: daily.mode, anchorId: daily.anchor.id, partnerId: daily.partner.id };
  return { mode: 'continue', anchorId: pool[0]?.id ?? null, partnerId: null };
};

const clock = (seconds: number): string => {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
};

const Side: React.FC<{ mark: string; entry: MudrecEntry; count: number }> = ({
  mark,
  entry,
  count,
}) => (
  <article
    className='mudrec-synth-side'
    data-request-id={entry.request.request_id}
    data-testid={`mudrec-synthesis-${mark}`}
  >
    <h3>
      {mark} · {entry.request.book.title || 'Без названия'}
    </h3>
    <p className='mudrec-hint'>{entry.request.command}</p>
    <blockquote className='mudrec-quote mudrec-selectable' data-mudrec-selectable=''>
      {entry.request.quote}
    </blockquote>
    {entry.request.thought && (
      <p className='mudrec-note mudrec-selectable' data-mudrec-selectable=''>
        Моя мысль: {entry.request.thought}
      </p>
    )}
    {entry.answer && (
      <div className='mudrec-answer mudrec-selectable' data-mudrec-selectable=''>
        {entry.answer}
      </div>
    )}
    <p className='mudrec-hint'>в синтезе: {count}</p>
  </article>
);

export const MudrecSynthesis: React.FC<{
  entries: MudrecEntry[];
  initialAnchorId?: string | null;
  rng?: Rng;
  onSubmit: (input: MudrecSelectionInput) => Promise<{ ok: boolean; message?: string }>;
}> = ({ entries, initialAnchorId, rng = Math.random, onSubmit }) => {
  const counts = loadSynthesisCounts();
  const deleted = useMemo(() => new Set(loadDeletedIds()), [entries]);
  const pool = useMemo(
    () =>
      entries
        .filter((entry) => !deleted.has(entry.request.request_id))
        .map((entry) => toCandidate(entry, counts)),
    [counts, deleted, entries],
  );
  const byId = useMemo(
    () => new Map(entries.map((entry) => [entry.request.request_id, entry])),
    [entries],
  );
  const [pair, setPair] = useState(() => openPair(entries, initialAnchorId, rng));
  const [own, setOwn] = useState('');
  const [picking, setPicking] = useState(false);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState('');
  const [timerMin, setTimerMin] = useState<3 | 4 | 5>(5);
  const [seconds, setSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (seconds === null || seconds <= 0) return;
    const id = window.setTimeout(
      () => setSeconds((value) => (value === null ? null : value - 1)),
      1000,
    );
    return () => window.clearTimeout(id);
  }, [seconds]);

  const anchor = pair.anchorId ? pool.find((card) => card.id === pair.anchorId) : undefined;
  const anchorEntry = pair.anchorId ? byId.get(pair.anchorId) : undefined;
  const partnerEntry =
    pair.mode === 'continue' || !pair.partnerId ? undefined : byId.get(pair.partnerId);
  const hint = SYNTHESIS_MODES.find((mode) => mode.id === pair.mode)?.hint ?? '';

  const applyMode = (mode: SynthesisMode) => {
    if (!anchor) {
      setPair({ mode, anchorId: pair.anchorId, partnerId: null });
      return;
    }
    const partner = mode === 'continue' ? null : pickPartner(mode, anchor, pool, rng, deleted);
    setPair({ mode, anchorId: anchor.id, partnerId: partner?.id ?? null });
    setPicking(false);
  };

  const another = () => {
    if (!anchor || pair.mode === 'continue') return;
    const skip = new Set(deleted);
    if (pair.partnerId) skip.add(pair.partnerId);
    const next = pickPartner(pair.mode, anchor, pool, rng, skip);
    if (next) setPair({ ...pair, partnerId: next.id });
  };

  const choose = (id: string) => {
    if (pair.mode === 'continue') {
      setPair({ ...pair, anchorId: id, partnerId: null });
    } else if (id !== pair.anchorId) {
      setPair({ ...pair, partnerId: id });
    }
    setPicking(false);
  };

  const send = async (force: boolean) => {
    if (!anchorEntry || sending) return;
    const text = own.trim();
    if (!text && !force) {
      setConfirmEmpty(true);
      return;
    }
    setConfirmEmpty(false);
    setSending(true);
    try {
      const result = await onSubmit({
        command: 'synthesis',
        quote: anchorEntry.request.quote,
        thought: text,
        tags: [],
        book: anchorEntry.request.book,
        location: anchorEntry.request.location,
        synthesis: {
          mode: pair.mode,
          cardA: anchorEntry,
          cardB: pair.mode === 'continue' ? null : (partnerEntry ?? null),
          own: text,
        },
      });
      setNote(
        result.ok
          ? 'Вопрос ушёл Мудрецу. Ответ появится карточкой.'
          : (result.message ?? 'Не отправилось'),
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div className='mudrec-synthesis' data-testid='mudrec-synthesis'>
      <p className='mudrec-hint'>Синтез дня — пара уже предложена. Тип и карточки можно сменить.</p>
      <div className='mudrec-segments' role='group' aria-label='Тип пары'>
        {SYNTHESIS_MODES.map((mode) => (
          <button
            key={mode.id}
            type='button'
            aria-pressed={pair.mode === mode.id}
            title={mode.hint}
            onClick={() => applyMode(mode.id)}
          >
            {mode.label}
          </button>
        ))}
      </div>
      <p className='mudrec-hint'>{hint}</p>
      {anchorEntry ? (
        <div className='mudrec-synth-pair'>
          <Side mark='A' entry={anchorEntry} count={counts[anchorEntry.request.request_id] ?? 0} />
          {pair.mode !== 'continue' && partnerEntry && (
            <Side
              mark='B'
              entry={partnerEntry}
              count={counts[partnerEntry.request.request_id] ?? 0}
            />
          )}
          {pair.mode !== 'continue' && !partnerEntry && (
            <p className='mudrec-hint'>Подходящей второй карточки нет.</p>
          )}
        </div>
      ) : (
        <p className='mudrec-hint'>Пока нет карточек. Сначала спросите Мудреца.</p>
      )}
      <div className='mudrec-actions'>
        <button
          type='button'
          className='mudrec-readd'
          disabled={pair.mode === 'continue'}
          onClick={another}
        >
          Другая пара
        </button>
        <button type='button' className='mudrec-readd' onClick={() => setPicking((open) => !open)}>
          Выбрать самому
        </button>
      </div>
      {picking && (
        <ul className='mudrec-compact'>
          {entries
            .filter((entry) => !deleted.has(entry.request.request_id))
            .filter(
              (entry) => pair.mode === 'continue' || entry.request.request_id !== pair.anchorId,
            )
            .map((entry) => (
              <li key={entry.request.request_id}>
                <button
                  type='button'
                  className='mudrec-compact-btn'
                  onClick={() => choose(entry.request.request_id)}
                >
                  <span className='mudrec-compact-title'>
                    {entry.request.book.title || 'Без названия'}
                  </span>
                  <span>{entry.request.quote}</span>
                </button>
              </li>
            ))}
        </ul>
      )}
      <div className='mudrec-timer'>
        <span className='mudrec-hint'>Мягкий таймер, не мешает отправке</span>
        {([3, 4, 5] as const).map((minutes) => (
          <button
            key={minutes}
            type='button'
            className='mudrec-readd'
            aria-pressed={timerMin === minutes}
            onClick={() => setTimerMin(minutes)}
          >
            {minutes} мин
          </button>
        ))}
        <button type='button' className='mudrec-readd' onClick={() => setSeconds(timerMin * 60)}>
          Пуск
        </button>
        {seconds !== null && seconds > 0 && <span>{clock(seconds)}</span>}
        {seconds === 0 && <span>Время вышло — можно звать Мудреца, когда будете готовы.</span>}
      </div>
      <label className='mudrec-hint'>
        Что их связывает? Какая третья мысль рождается?
        <textarea
          className='mudrec-field'
          aria-label='Что их связывает? Какая третья мысль рождается?'
          rows={5}
          value={own}
          onChange={(event) => setOwn(event.target.value)}
        />
      </label>
      {confirmEmpty && (
        <p className='mudrec-confirm' role='status'>
          Сначала попробуй сам — или всё равно показать?
          <button type='button' className='mudrec-readd' onClick={() => setConfirmEmpty(false)}>
            Попробую сам
          </button>
          <button type='button' className='mudrec-diary-btn' onClick={() => void send(true)}>
            Всё равно показать
          </button>
        </p>
      )}
      <button
        type='button'
        className='mudrec-diary-btn'
        disabled={!anchorEntry || sending}
        onClick={() => void send(false)}
      >
        Показать версию Мудреца
      </button>
      {note && (
        <p className='mudrec-note' role='status'>
          {note}
        </p>
      )}
    </div>
  );
};
