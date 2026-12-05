import type { MudrecContext, MudrecRecentHighlight } from './types';

/** Текст до и после выделения: целые абзацы, примерно до этого числа символов. */
export const MUDREC_SIDE_CHARS = 1500;
/** Описание книги в book_meta. */
export const MUDREC_DESCRIPTION_CHARS = 1000;
/** JSON объекта context без картинки, в байтах UTF-8. */
export const MUDREC_CONTEXT_MAX_BYTES = 12 * 1024;
export const MUDREC_HIGHLIGHT_LIMIT = 5;

export interface BookMetaInput {
  title?: string;
  author?: string;
  authors?: string[];
  publisher?: string;
  published?: string;
  language?: string | string[];
  subjects?: string[];
  description?: string;
  identifiers?: string[];
  series?: string;
  seriesIndex?: string;
  translator?: string;
  format?: string;
  filename?: string;
}

export interface TocLike {
  label: string;
  cfi?: string;
  subitems?: TocLike[];
}

export interface HighlightLike {
  type?: string;
  text?: string;
  note?: string;
  updatedAt?: number;
  createdAt?: number;
  deletedAt?: number | null;
}

export interface MudrecContextSources {
  range?: Range | null;
  ranges?: Range[];
  quote?: string;
  toc?: TocLike[];
  cfi?: string;
  sectionLabel?: string;
  compareCfi?: (itemCfi: string, target: string) => number;
  page?: number | null;
  totalPages?: number | null;
  percent?: number | null;
  /** Индекс секции с нуля, как в читалке. В запрос уходит номер с единицы. */
  sectionIndex?: number | null;
  book?: unknown;
  metadata?: unknown;
  notes?: unknown;
}

const norm = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const authorsMatchPublisher = (author: string, publisher?: string): boolean => {
  const left = norm(author);
  const right = norm(publisher ?? '');
  if (!left || !right) return false;
  if (left === right) return true;
  return left.length >= 4 && right.length >= 4 && (left.includes(right) || right.includes(left));
};

const cleanName = (value: string) => value.replace(/[\s,;:–—-]+$/u, '').trim();

const looksLikeName = (value: string): boolean => {
  const text = value.trim();
  if (text.length < 3 || text.length > 80) return false;
  if (!/\p{L}/u.test(text)) return false;
  return /[\s,]|\p{L}\./u.test(text);
};

const stripExt = (filename?: string) => filename?.replace(/\.[^.\\/]+$/u, '');

/** Дефис между буквой/точкой и заглавной: «Ф.Д.C.-Великие» → «Ф.Д.C.». Без lookbehind. */
const cutHardHyphen = (text: string): string => {
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] !== '-') continue;
    const before = text[i - 1] ?? '';
    const after = text[i + 1] ?? '';
    if (/[\p{L}.]/u.test(before) && /\p{Lu}/u.test(after)) return text.slice(0, i);
  }
  return text;
};

const nameFromLabel = (raw?: string): string | undefined => {
  const text = raw?.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  const spaced = text.split(/\s+[-–—]\s+/u)[0] ?? '';
  if (spaced && spaced !== text && looksLikeName(spaced)) return cleanName(spaced);
  const hard = cutHardHyphen(text);
  if (hard && hard !== text && looksLikeName(hard)) return cleanName(hard);
  const lead = text.match(
    /^(\p{Lu}[\p{L}'’-]+,\s*(?:\p{Lu}\.\s*){1,4}|\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}\.){1,4})(?=\s+\p{Lu})/u,
  );
  if (lead?.[1] && looksLikeName(lead[1]) && lead[1].length < text.length)
    return cleanName(lead[1]);
  return undefined;
};

export const guessAuthor = (title?: string, filename?: string): string | undefined => {
  for (const label of [title, stripExt(filename)]) {
    const name = nameFromLabel(label);
    if (name) return name;
  }
  return undefined;
};

const cutDescription = (value: string): string => {
  const plain = value
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= MUDREC_DESCRIPTION_CHARS) return plain;
  const cut = plain.slice(0, MUDREC_DESCRIPTION_CHARS);
  const space = cut.lastIndexOf(' ');
  return (space > MUDREC_DESCRIPTION_CHARS - 40 ? cut.slice(0, space) : cut).trim();
};

const textOf = (value: unknown): string => {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (!value || typeof value !== 'object') return '';
  if ('name' in value) return textOf((value as { name: unknown }).name);
  if ('value' in value) return textOf((value as { value: unknown }).value);
  const first = Object.values(value as Record<string, unknown>).find(
    (item) => typeof item === 'string',
  );
  return typeof first === 'string' ? first.trim() : '';
};

const listOf = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap((item) => listOf(item));
  const text = textOf(value);
  return text ? [text] : [];
};

export const buildBookMeta = (input: BookMetaInput): NonNullable<MudrecContext['book_meta']> => {
  const meta: NonNullable<MudrecContext['book_meta']> = {};
  const put = (key: keyof NonNullable<MudrecContext['book_meta']>, value: unknown) => {
    if (typeof value === 'string' && value.trim()) {
      (meta as Record<string, unknown>)[key] = value.trim();
    } else if (Array.isArray(value) && value.length) {
      (meta as Record<string, unknown>)[key] = value;
    }
  };
  put('title', input.title);
  const authors = (input.authors ?? []).map((name) => name.trim()).filter(Boolean);
  if (!authors.length && input.author?.trim()) authors.push(input.author.trim());
  if (authors.length) meta.authors = authors;
  put('publisher', input.publisher);
  put('published', input.published);
  if (Array.isArray(input.language)) put('language', input.language.filter(Boolean).join(', '));
  else put('language', input.language);
  if (input.subjects?.length)
    meta.subjects = input.subjects.map((item) => item.trim()).filter(Boolean);
  if (input.description?.trim()) meta.description = cutDescription(input.description);
  if (input.identifiers?.length) {
    meta.identifiers = [...new Set(input.identifiers.map((item) => item.trim()).filter(Boolean))];
  }
  put('series', input.series);
  put('series_index', input.seriesIndex);
  put('translator', input.translator);
  put('format', input.format);
  put('filename', input.filename);
  const author = input.author ?? '';
  const empty = !author.trim();
  if (empty || authorsMatchPublisher(author, input.publisher)) {
    const guess = guessAuthor(input.title, input.filename);
    if (guess && norm(guess) !== norm(author)) {
      meta.author_guess = guess;
      meta.author_guess_reason = empty ? 'empty' : 'matches_publisher';
    }
  }
  return meta;
};

const trimEdge = (text: string, limit: number, side: 'before' | 'after'): string => {
  if (text.length <= limit) return text.trim();
  if (side === 'before') {
    const cut = text.slice(-limit);
    const trimmed = cut.replace(/^\S+\s+/u, '');
    return (trimmed || cut).trim();
  }
  const cut = text.slice(0, limit);
  const trimmed = cut.replace(/\s+\S+$/u, '');
  return (trimmed || cut).trim();
};

/** Абзацы уже в порядке чтения. `before` набирает их с конца, `after` — с начала. */
export const takeParagraphs = (
  paragraphs: string[],
  side: 'before' | 'after',
  limit = MUDREC_SIDE_CHARS,
): string => {
  const ordered = side === 'before' ? [...paragraphs].reverse() : [...paragraphs];
  const kept: string[] = [];
  let used = 0;
  for (const raw of ordered) {
    const piece = raw.trim();
    if (!piece) continue;
    const sep = used > 0 ? 1 : 0;
    if (used + sep + piece.length <= limit) {
      kept.push(piece);
      used += sep + piece.length;
      continue;
    }
    if (kept.length === 0) return trimEdge(piece, limit, side);
    break;
  }
  return (side === 'before' ? kept.reverse() : kept).join('\n');
};

export const contextByteSize = (context: MudrecContext): number =>
  new TextEncoder().encode(JSON.stringify(context)).length;

const shrinkSide = (text: string | undefined, limit: number, side: 'before' | 'after') => {
  if (!text) return undefined;
  const next = takeParagraphs(text.split('\n'), side, limit);
  return next || undefined;
};

export const fitContext = (
  context: MudrecContext,
  maxBytes = MUDREC_CONTEXT_MAX_BYTES,
): MudrecContext => {
  let ctx: MudrecContext = { ...context };
  const over = () => contextByteSize(ctx) > maxBytes;
  if (!over()) return ctx;
  while (ctx.recent_highlights?.length && over()) {
    ctx = { ...ctx, recent_highlights: ctx.recent_highlights.slice(0, -1) };
  }
  if (!ctx.recent_highlights?.length) {
    const { recent_highlights: _drop, ...rest } = ctx;
    ctx = rest;
  }
  if (over() && ctx.full_quote) {
    const { full_quote: _drop, ...rest } = ctx;
    ctx = rest;
  }
  let budget = MUDREC_SIDE_CHARS;
  while ((ctx.before || ctx.after) && over() && budget > 80) {
    budget = Math.floor(budget * 0.5);
    const before = shrinkSide(ctx.before, budget, 'before');
    const after = shrinkSide(ctx.after, budget, 'after');
    const next = { ...ctx };
    if (before) next.before = before;
    else delete next.before;
    if (after) next.after = after;
    else delete next.after;
    ctx = next;
  }
  if (over() && ctx.book_meta?.description) {
    const { description: _drop, ...bookMeta } = ctx.book_meta;
    ctx = { ...ctx, book_meta: bookMeta };
  }
  if (over()) {
    const {
      before: _b,
      after: _a,
      full_quote: _q,
      recent_highlights: _h,
      section_heading: _s,
      ...rest
    } = ctx;
    ctx = rest;
  }
  if (over()) {
    ctx = {
      ...(ctx.chapter ? { chapter: ctx.chapter } : {}),
      ...(ctx.toc_path?.length ? { toc_path: ctx.toc_path } : {}),
      ...(ctx.progress ? { progress: ctx.progress } : {}),
      ...(ctx.book_meta?.title ? { book_meta: { title: ctx.book_meta.title } } : {}),
    };
  }
  return ctx;
};

export const recentHighlights = (
  notes: HighlightLike[],
  limit = MUDREC_HIGHLIGHT_LIMIT,
): MudrecRecentHighlight[] =>
  notes
    .filter(
      (note) =>
        !note.deletedAt &&
        note.type !== 'bookmark' &&
        note.type !== 'notebook' &&
        note.type !== 'ink',
    )
    .map((note) => ({
      quote: (note.text ?? '').replace(/\s+/g, ' ').trim(),
      note: (note.note ?? '').replace(/\s+/g, ' ').trim(),
      at: note.updatedAt ?? note.createdAt ?? 0,
    }))
    .filter((note) => note.quote || note.note)
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)
    .map(({ quote, note }) => (note ? { quote, note } : { quote }));

const bestPath = (
  toc: TocLike[],
  cfi: string,
  compare: (itemCfi: string, target: string) => number,
): TocLike[] => {
  let best: TocLike[] = [];
  for (const item of toc) {
    if (!item.cfi) {
      const sub = item.subitems?.length ? bestPath(item.subitems, cfi, compare) : [];
      if (sub.length) return [item, ...sub];
      continue;
    }
    const cmp = compare(item.cfi, cfi);
    if (cmp === 0) {
      const sub = item.subitems?.length ? bestPath(item.subitems, cfi, compare) : [];
      return sub.length ? [item, ...sub] : [item];
    }
    if (cmp < 0) {
      const sub = item.subitems?.length ? bestPath(item.subitems, cfi, compare) : [];
      best = sub.length ? [item, ...sub] : [item];
      continue;
    }
    break;
  }
  return best;
};

export const tocLabels = (
  toc: TocLike[],
  cfi: string,
  compare: (itemCfi: string, target: string) => number,
): string[] => {
  if (!cfi || toc.length === 0) return [];
  return bestPath(toc, cfi, compare)
    .map((item) => item.label.trim())
    .filter(Boolean);
};

const compact = (text: string) => text.replace(/\s+/g, '');

export const joinHyphenBreaks = (text: string): string =>
  text.replace(/(\p{L})[-\u2010\u00AD]\s+(\p{Ll})/gu, '$1$2').replace(/\u00AD/g, '');

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'rt']);

export const readRangeText = (range: Range): string => {
  const root = range.commonAncestorContainer;
  const doc = root.ownerDocument ?? range.startContainer.ownerDocument;
  if (!doc) return '';
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const tag =
        node.nodeType === Node.ELEMENT_NODE
          ? (node as Element).tagName.toLowerCase()
          : (node.parentElement?.tagName.toLowerCase() ?? '');
      if (SKIP_TAGS.has(tag)) return NodeFilter.FILTER_REJECT;
      try {
        return range.intersectsNode(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      } catch {
        return NodeFilter.FILTER_REJECT;
      }
    },
  });
  let text = '';
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.nodeType === Node.TEXT_NODE) {
      const data = (node as Text).data;
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : data.length;
      if (end > start) text += data.slice(start, end);
    } else {
      const tag = (node as Element).tagName.toLowerCase();
      if ((tag === 'p' || tag === 'br' || /^h[1-6]$/.test(tag)) && text && !text.endsWith('\n')) {
        text += '\n';
      }
    }
  }
  return text;
};

const streamAfter = (range: Range): string => {
  const node = range.endContainer;
  if (node.nodeType === Node.TEXT_NODE) {
    const rest = (node as Text).data.slice(range.endOffset);
    if (rest) return rest;
  }
  const doc = node.ownerDocument;
  const root = doc?.body ?? doc?.documentElement;
  if (!doc || !root) return '';
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let current: Node | null;
  while ((current = walker.nextNode())) nodes.push(current as Text);
  const index = node.nodeType === Node.TEXT_NODE ? nodes.indexOf(node as Text) : -1;
  let out = '';
  for (const text of nodes.slice(index + 1)) {
    out += text.data;
    if (out.length > 80) break;
  }
  return out;
};

const caretAtLineEnd = (range: Range): boolean => {
  const node = range.endContainer;
  if (node.nodeType !== Node.TEXT_NODE) return false;
  const data = (node as Text).data;
  if (range.endOffset >= data.length) return false;
  const doc = node.ownerDocument;
  if (!doc) return false;
  try {
    const next = doc.createRange();
    next.setStart(node, range.endOffset);
    next.setEnd(node, range.endOffset + 1);
    const rects = [...next.getClientRects()].filter((rect) => rect.width || rect.height);
    const end = doc.createRange();
    end.setStart(node, Math.max(0, range.endOffset - 1));
    end.setEnd(node, range.endOffset);
    const prev = [...end.getClientRects()].filter((rect) => rect.height);
    const a = prev[0];
    const b = rects[0];
    if (!a || !b) return false;
    return b.top >= a.bottom - a.height * 0.35;
  } catch {
    return false;
  }
};

const hyphenTail = (range: Range): string => {
  const stream = streamAfter(range);
  const broken = stream.match(/^(?:[-\u2010\u00AD]|\s)+(\p{L}+)/u);
  if (broken?.[1] && /[-\u2010\u00AD\n]/.test(broken[0])) return broken[1];
  if (/^\p{L}/u.test(stream) && caretAtLineEnd(range)) return stream.match(/^\p{L}+/u)?.[0] ?? '';
  return '';
};

export const extendHyphenatedEnd = (range: Range, text: string): string => {
  if (!/\p{L}$/u.test(text.trimEnd())) return text;
  try {
    const extra = hyphenTail(range);
    return extra ? `${text.trimEnd()}${extra}` : text;
  } catch {
    return text;
  }
};

const preferText = (current: string, next: string): string => {
  if (compact(next).length > compact(current).length) return next;
  if (compact(current).length > compact(next).length) return current;
  return current.includes('\u00AD') && !next.includes('\u00AD') ? next : current;
};

export const repairQuote = (
  quote: string,
  ranges: Range[],
): { quote: string; full_quote?: string } => {
  const original = quote.trim();
  let rebuilt = '';
  try {
    for (const range of ranges) {
      let walked = '';
      try {
        walked = joinHyphenBreaks(readRangeText(range));
      } catch {
        walked = '';
      }
      let viaString = '';
      try {
        viaString = joinHyphenBreaks(range.toString());
      } catch {
        viaString = '';
      }
      const base = preferText(walked, viaString);
      const part = extendHyphenatedEnd(range, base).trim();
      if (part) rebuilt = rebuilt ? `${rebuilt}\n${part}` : part;
    }
  } catch {
    rebuilt = '';
  }
  const repaired = preferText(joinHyphenBreaks(original), rebuilt).trim();
  if (!repaired) return { quote: original };
  if (repaired !== original) return { quote: repaired, full_quote: repaired };
  return { quote: repaired };
};

const BLOCKS = 'p, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6, pre, figcaption';
const MONTH =
  /январ|феврал|марта|марте|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|january|february|march|april|may|june|july|august|september|october|november|december/i;
const SALUTATION = /^(дорогой|дорогая|милый|милая|dear|my dear|любезн|сын мой|мой сын)(?!\p{L})/iu;

const blockText = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ').trim();

const isLetterLine = (element: Element): boolean => {
  const text = blockText(element);
  if (!text || text.length > 180) return false;
  if (SALUTATION.test(text)) return true;
  return MONTH.test(text) && /\b(1[5-9]\d{2}|20\d{2})\b/.test(text);
};

const plainBlockText = (element: Element, range: Range, edge: 'before' | 'after'): string => {
  const doc = element.ownerDocument;
  if (!doc) return '';
  try {
    const slice = doc.createRange();
    if (edge === 'before') {
      slice.selectNodeContents(element);
      slice.setEnd(range.startContainer, range.startOffset);
    } else {
      slice.setStart(range.endContainer, range.endOffset);
      slice.selectNodeContents(element);
      slice.setStart(range.endContainer, range.endOffset);
    }
    return readRangeText(slice)
      .replace(/[ \t]+\n/g, '\n')
      .trim();
  } catch {
    return '';
  }
};

const passageAround = (
  range: Range,
): { before?: string; after?: string; section_heading?: string } => {
  const doc = range.startContainer.ownerDocument;
  const root = doc?.body ?? doc?.documentElement;
  if (!doc || !root) return {};
  const blocks = [...root.querySelectorAll(BLOCKS)];
  const startEl =
    (range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as Element)
      : range.startContainer.parentElement
    )?.closest(BLOCKS) ?? null;
  const endEl =
    (range.endContainer.nodeType === Node.ELEMENT_NODE
      ? (range.endContainer as Element)
      : range.endContainer.parentElement
    )?.closest(BLOCKS) ?? startEl;
  const start = startEl ? blocks.indexOf(startEl) : -1;
  const end = endEl ? blocks.indexOf(endEl) : start;
  const beforeParts: string[] = [];
  if (start > 0) beforeParts.push(...blocks.slice(0, start).map(blockText));
  if (start >= 0 && startEl) beforeParts.push(plainBlockText(startEl, range, 'before'));
  const afterParts: string[] = [];
  if (end >= 0 && endEl) afterParts.push(plainBlockText(endEl, range, 'after'));
  if (end >= 0 && end < blocks.length - 1) afterParts.push(...blocks.slice(end + 1).map(blockText));
  const before = takeParagraphs(beforeParts.filter(Boolean), 'before');
  const after = takeParagraphs(afterParts.filter(Boolean), 'after');
  let sectionHeading = '';
  if (start > 0) {
    const lines: string[] = [];
    for (let i = start - 1; i >= 0 && lines.length < 4; i--) {
      const block = blocks[i]!;
      if (!isLetterLine(block)) break;
      lines.unshift(blockText(block));
    }
    if (lines.length) sectionHeading = lines.join('\n');
    if (!sectionHeading) {
      for (let i = start - 1; i >= 0; i--) {
        const block = blocks[i]!;
        if (/^h[1-6]$/i.test(block.tagName)) {
          sectionHeading = blockText(block);
          break;
        }
      }
    }
  }
  return {
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    ...(sectionHeading ? { section_heading: sectionHeading } : {}),
  };
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const basename = (path: unknown): string => {
  if (typeof path !== 'string' || !path.trim()) return '';
  const parts = path.split(/[/\\]/u);
  return parts[parts.length - 1] ?? '';
};

const seriesOf = (meta: Record<string, unknown>): { series?: string; seriesIndex?: string } => {
  if (typeof meta['series'] === 'string' && meta['series'].trim()) {
    const index = meta['seriesIndex'];
    return {
      series: meta['series'].trim(),
      seriesIndex: index == null ? undefined : String(index),
    };
  }
  const belongs = asRecord(meta['belongsTo']);
  const series = belongs['series'];
  const first = Array.isArray(series) ? series[0] : series;
  const record = asRecord(first);
  if (typeof record['name'] === 'string' && record['name'].trim()) {
    return {
      series: record['name'].trim(),
      seriesIndex: record['position'] == null ? undefined : String(record['position']),
    };
  }
  return {};
};

const translatorOf = (meta: Record<string, unknown>): string => {
  const columns = meta['calibreColumns'];
  if (!Array.isArray(columns)) return '';
  for (const column of columns) {
    const record = asRecord(column);
    const label = `${textOf(record['name'])} ${textOf(record['label'])}`;
    if (!/translator|перевод/i.test(label)) continue;
    const value = record['value'];
    if (Array.isArray(value))
      return value
        .map((item) => textOf(item))
        .filter(Boolean)
        .join(', ');
    return textOf(value);
  }
  return '';
};

const bookMetaFrom = (book: unknown, metadata: unknown) => {
  const row = asRecord(book);
  const meta = asRecord(metadata);
  const author = textOf(row['author']) || textOf(meta['author']);
  const authors = listOf(meta['author']);
  const identifiers = [
    ...listOf(meta['isbn']),
    ...listOf(meta['identifier']),
    ...listOf(meta['altIdentifier']),
  ];
  const language = meta['language'];
  const series = seriesOf(meta);
  return buildBookMeta({
    title: textOf(row['title']) || textOf(meta['title']),
    author,
    authors: authors.length ? authors : undefined,
    publisher: textOf(meta['publisher']),
    published: textOf(meta['published']),
    language: Array.isArray(language)
      ? language.map((item) => textOf(item)).filter(Boolean)
      : textOf(language) || textOf(row['primaryLanguage']),
    subjects: listOf(meta['subject']),
    description: textOf(meta['description']),
    identifiers,
    series: series.series,
    seriesIndex: series.seriesIndex,
    translator: translatorOf(meta),
    format: textOf(row['format']) || textOf(row['docFormat']),
    filename:
      textOf(row['originalFilename']) || basename(row['filePath']) || textOf(row['sourceTitle']),
  });
};

const finite = (value: number | null | undefined): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

export const buildMudrecContext = (
  sources: MudrecContextSources,
): { quote: string; context?: MudrecContext } => {
  const ranges = sources.ranges ?? (sources.range ? [sources.range] : []);
  let quote = (sources.quote ?? '').trim();
  const context: MudrecContext = {};
  try {
    const repaired = repairQuote(quote, ranges);
    quote = repaired.quote || quote;
    if (repaired.full_quote) context.full_quote = repaired.full_quote;
  } catch {
    // Цитата остаётся как есть.
  }
  if (sources.range) {
    try {
      Object.assign(context, passageAround(sources.range));
    } catch {
      // Окрестность выделения необязательна.
    }
  }
  try {
    if (sources.toc && sources.compareCfi && sources.cfi) {
      const path = tocLabels(sources.toc, sources.cfi, sources.compareCfi);
      if (path.length) {
        context.toc_path = path;
        context.chapter = path[path.length - 1];
      }
    }
  } catch {
    // Оглавление необязательно.
  }
  if (!context.chapter && sources.sectionLabel?.trim())
    context.chapter = sources.sectionLabel.trim();
  try {
    const bookMeta = bookMetaFrom(sources.book, sources.metadata);
    if (bookMeta && Object.keys(bookMeta).length) context.book_meta = bookMeta;
  } catch {
    // Метаданные необязательны.
  }
  const page = finite(sources.page);
  const total = finite(sources.totalPages);
  const percent = finite(sources.percent);
  const section =
    typeof sources.sectionIndex === 'number' && sources.sectionIndex >= 0
      ? sources.sectionIndex + 1
      : undefined;
  if (page != null || total != null || percent != null || section != null) {
    context.progress = {
      ...(page != null ? { page } : {}),
      ...(total != null ? { total_pages: total } : {}),
      ...(percent != null ? { percent } : {}),
      ...(section != null ? { section } : {}),
    };
  }
  try {
    if (Array.isArray(sources.notes)) {
      const highlights = recentHighlights(sources.notes as HighlightLike[]);
      if (highlights.length) context.recent_highlights = highlights;
    }
  } catch {
    // Заметки необязательны.
  }
  const fitted = fitContext(context);
  return { quote, ...(Object.keys(fitted).length ? { context: fitted } : {}) };
};
