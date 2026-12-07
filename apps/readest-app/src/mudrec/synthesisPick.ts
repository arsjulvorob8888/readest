import type { SynthesisMode } from './types';

/** Карточка, из которой считается близость. Удалённые сюда не попадают. */
export interface SynthesisCandidate {
  id: string;
  quote: string;
  thought: string;
  answer: string;
  command: string;
  tags: string[];
  bookTitle: string;
  createdAt: string;
  synthesisCount: number;
}

export type Rng = () => number;

export const SYNTHESIS_MODES: readonly {
  id: SynthesisMode;
  label: string;
  hint: string;
}[] = [
  {
    id: 'continue',
    label: 'Продолжение',
    hint: 'Второй карточки нет — продлите первую мысль сами.',
  },
  {
    id: 'near',
    label: 'Близкая',
    hint: 'Другая книга, много общих слов и тегов.',
  },
  {
    id: 'far',
    label: 'Далёкая',
    hint: 'Мало общего: чаще старые и ещё не сведённые.',
  },
  {
    id: 'opposite',
    label: 'Противоположная',
    hint: 'Спор, стальной человек или слова контраста.',
  },
];

const byId = (left: SynthesisCandidate, right: SynthesisCandidate): number =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/** Сравнение цитат: регистр, пробелы, знаки и многоточие не считаются. */
export const normalizeQuote = (quote: string): string =>
  quote
    .toLowerCase()
    .replace(/\u2026/g, '')
    .replace(/\.{2,}/g, '')
    .replace(/[^0-9a-zа-яё]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Одинаковые цитаты и случай, когда одна целиком лежит в другой.
 * Короткий обрывок короче 8 букв сам по себе не «съедает» длинную цитату,
 * но точное совпадение после нормализации считается всегда.
 */
export const quotesAreSame = (leftQuote: string, rightQuote: string): boolean => {
  const left = normalizeQuote(leftQuote);
  const right = normalizeQuote(rightQuote);
  if (!left || !right) return false;
  if (left === right) return true;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  return shorter.length >= 8 && longer.includes(shorter);
};

const tokens = (text: string): Set<string> => {
  const out = new Set<string>();
  for (const part of text.toLowerCase().split(/[^0-9a-zа-яё]+/)) {
    if (part.length >= 4) out.add(part);
  }
  return out;
};

const tagsOf = (card: SynthesisCandidate): Set<string> => {
  const tags = new Set<string>();
  for (const tag of card.tags) {
    const clean = tag.trim().toLowerCase();
    if (clean) tags.add(clean);
  }
  return tags;
};

const sharedCount = (left: Set<string>, right: Set<string>): number => {
  let count = 0;
  for (const item of left) if (right.has(item)) count += 1;
  return count;
};

/** Общие теги и слова длиннее трёх букв. */
export const overlapScore = (left: SynthesisCandidate, right: SynthesisCandidate): number =>
  sharedCount(tagsOf(left), tagsOf(right)) +
  sharedCount(tokens(`${left.quote}\n${left.thought}`), tokens(`${right.quote}\n${right.thought}`));

const sameBook = (left: SynthesisCandidate, right: SynthesisCandidate): boolean =>
  left.bookTitle.trim().toLowerCase() === right.bookTitle.trim().toLowerCase();

const ageFactor = (card: SynthesisCandidate, nowMs: number): number => {
  const created = Date.parse(card.createdAt);
  const ageDays = Number.isFinite(created) ? Math.max(0, (nowMs - created) / 86400000) : 0;
  return 1 + Math.min(ageDays, 3650) / 365;
};

const rarityFactor = (card: SynthesisCandidate): number =>
  card.synthesisCount <= 0 ? 4 : 1 / (1 + card.synthesisCount);

/** Чем меньше общего, чем старше карточка и чем реже она была в синтезе. */
export const farWeight = (
  anchor: SynthesisCandidate,
  candidate: SynthesisCandidate,
  nowMs: number,
): number =>
  (1 / (1 + overlapScore(anchor, candidate))) *
  ageFactor(candidate, nowMs) *
  rarityFactor(candidate);

const CONTRAST =
  /(?:^|[^0-9a-zа-яё])(?:не|нет|но|против|наоборот|однако|хотя|вопреки|спор)(?=$|[^0-9a-zа-яё])|противополож|отрица|контраст/;

const hasContrast = (text: string): boolean => CONTRAST.test(text.toLowerCase());

/** Локальная эвристика. Ноль тоже годится: тогда берётся любая другая карточка. */
export const oppositeScore = (
  anchor: SynthesisCandidate,
  candidate: SynthesisCandidate,
): number => {
  let score = 0;
  if (candidate.command === 'Спор с автором' || candidate.command === 'Стальной человек')
    score += 5;
  const blob = `${candidate.quote}\n${candidate.thought}\n${candidate.answer}`;
  if (hasContrast(blob)) score += 3;
  const anchorTags = [...tagsOf(anchor)].filter((tag) => hasContrast(tag));
  const candidateTags = [...tagsOf(candidate)].filter((tag) => hasContrast(tag));
  score += 2 * sharedCount(new Set(anchorTags), new Set(candidateTags));
  return score;
};

const pickWeighted = <T>(items: T[], weights: number[], rng: Rng): T | null => {
  if (items.length === 0) return null;
  const safe = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
  const total = safe.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return items[0] ?? null;
  let mark = rng() * total;
  for (let index = 0; index < items.length; index += 1) {
    mark -= safe[index] ?? 0;
    if (mark <= 0) return items[index] ?? null;
  }
  return items[items.length - 1] ?? null;
};

const othersOf = (
  anchor: SynthesisCandidate,
  pool: SynthesisCandidate[],
  exclude: ReadonlySet<string>,
): SynthesisCandidate[] =>
  pool.filter((card) => card.id !== anchor.id && !exclude.has(card.id)).sort(byId);

/** `rng` — число от 0 до 1. При равенстве и в весе «далёкой» выбор от него. */
export const pickPartner = (
  mode: SynthesisMode,
  anchor: SynthesisCandidate,
  pool: SynthesisCandidate[],
  rng: Rng,
  exclude: ReadonlySet<string> = new Set(),
  nowMs: number = Date.now(),
): SynthesisCandidate | null => {
  if (mode === 'continue') return null;
  const others = othersOf(anchor, pool, exclude).filter(
    (card) => !quotesAreSame(anchor.quote, card.quote),
  );
  if (others.length === 0) return null;
  if (mode === 'near') {
    const scored = others
      .map((card) => ({
        card,
        score: sameBook(anchor, card) ? 0 : overlapScore(anchor, card),
      }))
      .filter((item) => item.score > 0);
    if (scored.length === 0) return null;
    const best = Math.max(...scored.map((item) => item.score));
    const tied = scored.filter((item) => item.score === best).map((item) => item.card);
    return pickWeighted(
      tied,
      tied.map(() => 1),
      rng,
    );
  }
  if (mode === 'far') {
    return pickWeighted(
      others,
      others.map((card) => farWeight(anchor, card, nowMs)),
      rng,
    );
  }
  const scored = others.map((card) => ({ card, score: oppositeScore(anchor, card) }));
  const best = Math.max(...scored.map((item) => item.score));
  const tied =
    best > 0 ? scored.filter((item) => item.score === best).map((item) => item.card) : others;
  return pickWeighted(
    tied,
    tied.map(() => 1),
    rng,
  );
};

const selfWeight = (card: SynthesisCandidate, nowMs: number): number =>
  ageFactor(card, nowMs) * rarityFactor(card);

/** Одна далёкая или противоположная пара. Мало карточек — null. */
export const suggestDailyPair = (
  pool: SynthesisCandidate[],
  rng: Rng,
  exclude: ReadonlySet<string> = new Set(),
  nowMs: number = Date.now(),
): { mode: 'far' | 'opposite'; anchor: SynthesisCandidate; partner: SynthesisCandidate } | null => {
  const eligible = pool.filter((card) => !exclude.has(card.id)).sort(byId);
  if (eligible.length < 2) return null;
  const anchor = pickWeighted(
    eligible,
    eligible.map((card) => selfWeight(card, nowMs)),
    rng,
  );
  if (!anchor) return null;
  const first: 'far' | 'opposite' = rng() < 0.5 ? 'far' : 'opposite';
  const second: 'far' | 'opposite' = first === 'far' ? 'opposite' : 'far';
  const firstPartner = pickPartner(first, anchor, eligible, rng, exclude, nowMs);
  if (firstPartner) return { mode: first, anchor, partner: firstPartner };
  const secondPartner = pickPartner(second, anchor, eligible, rng, exclude, nowMs);
  if (!secondPartner) return null;
  return { mode: second, anchor, partner: secondPartner };
};
