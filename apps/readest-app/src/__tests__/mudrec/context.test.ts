import { describe, expect, it } from 'vitest';

import {
  MUDREC_CONTEXT_MAX_BYTES,
  MUDREC_DESCRIPTION_CHARS,
  MUDREC_SIDE_CHARS,
  authorsMatchPublisher,
  buildBookMeta,
  buildMudrecContext,
  contextByteSize,
  fitContext,
  guessAuthor,
  joinHyphenBreaks,
  recentHighlights,
  repairQuote,
  takeParagraphs,
  tocLabels,
} from '@/mudrec/context';
import { buildRequest } from '@/mudrec/payload';
import type { MudrecContext } from '@/mudrec/types';

const chesterfield =
  'Честерфилд Ф.Д.C.-Великие книги великих людей.В 3 т.Т.2.Честерфилд,Ф.Д.С.Письма к сыну-2009';

describe('author_guess', () => {
  it('берёт имя из названия, если автор пуст, и помечает догадку', () => {
    const meta = buildBookMeta({
      title: chesterfield,
      author: '',
      publisher: 'RIPOL classic',
      filename: 'letters.epub',
    });
    expect(meta.author_guess).toBe('Честерфилд Ф.Д.C.');
    expect(meta.author_guess_reason).toBe('empty');
    expect(guessAuthor(chesterfield)).toBe('Честерфилд Ф.Д.C.');
  });

  it('берёт имя из названия, если автор совпадает с издательством', () => {
    const meta = buildBookMeta({
      title: chesterfield,
      author: 'RIPOL classic',
      publisher: 'RIPOL classic',
    });
    expect(authorsMatchPublisher('RIPOL classic', 'RIPOL classic')).toBe(true);
    expect(meta.author_guess).toBe('Честерфилд Ф.Д.C.');
    expect(meta.author_guess_reason).toBe('matches_publisher');
  });

  it('не подменяет автора, который не похож на издательство', () => {
    const meta = buildBookMeta({
      title: chesterfield,
      author: 'Честерфилд',
      publisher: 'RIPOL classic',
    });
    expect(meta.author_guess).toBeUndefined();
    expect(meta.author_guess_reason).toBeUndefined();
  });

  it('берёт имя из файла, если в названии его нет', () => {
    expect(guessAuthor('Письма к сыну', 'Честерфилд Ф.Д.С.-Письма к сыну.epub')).toBe(
      'Честерфилд Ф.Д.С.',
    );
  });
});

describe('лимиты context', () => {
  it('режет описание по границе слова примерно до 1000 символов', () => {
    const word = 'слово ';
    const description = word.repeat(400);
    const meta = buildBookMeta({ title: 'Книга', author: 'Автор', description });
    expect(meta.description!.length).toBeLessThanOrEqual(MUDREC_DESCRIPTION_CHARS);
    expect(meta.description!.endsWith('слово')).toBe(true);
    expect(meta.description!.length).toBeGreaterThan(MUDREC_DESCRIPTION_CHARS - word.length);
  });

  it('берёт целые абзацы, пока сторона не длиннее лимита', () => {
    const paragraphs = ['аааа'.repeat(150), 'бббб'.repeat(150), 'вввв'.repeat(150)];
    const before = takeParagraphs(paragraphs, 'before', MUDREC_SIDE_CHARS);
    expect(before).toBe(`${paragraphs[1]}\n${paragraphs[2]}`);
    expect(before.length).toBeLessThanOrEqual(MUDREC_SIDE_CHARS);
    const after = takeParagraphs(paragraphs, 'after', MUDREC_SIDE_CHARS);
    expect(after).toBe(`${paragraphs[0]}\n${paragraphs[1]}`);
  });

  it('у длинного абзаца оставляет край, ближайший к выделению', () => {
    const paragraph = `${'начало '.repeat(40)}конец`;
    const before = takeParagraphs([paragraph], 'before', 40);
    expect(before.endsWith('конец')).toBe(true);
    expect(before.length).toBeLessThanOrEqual(40);
    expect(paragraph.startsWith(before)).toBe(false);
  });

  it('ужимает context до 12 КБ', () => {
    const huge = 'я'.repeat(20_000);
    const fitted = fitContext({
      before: huge,
      after: huge,
      full_quote: huge,
      chapter: 'Письмо',
      book_meta: { title: 'Книга', description: huge },
      recent_highlights: Array.from({ length: 5 }, (_, i) => ({
        quote: huge,
        note: `заметка ${i}`,
      })),
    });
    expect(contextByteSize(fitted)).toBeLessThanOrEqual(MUDREC_CONTEXT_MAX_BYTES);
    expect(fitted.chapter).toBe('Письмо');
    expect(fitted.book_meta?.title).toBe('Книга');
  });
});

describe('сбор context', () => {
  const mount = (html: string) => {
    const doc = document.implementation.createHTMLDocument('section');
    doc.body.innerHTML = html;
    return doc;
  };

  it('даёт абзацы вокруг выделения, главу из оглавления и шапку письма', () => {
    const doc = mount(`
      <h1>Часть первая</h1>
      <h2>Письмо двенадцатое</h2>
      <p>Лондон, 15 октября 1748 г.</p>
      <p>Дорогой мой мальчик!</p>
      <p>До выделения и поэто­му после выделения.</p>
      <p>Следующий абзац письма.</p>
    `);
    const text = doc.body.querySelectorAll('p')[2]!.firstChild as Text;
    const raw = text.data;
    const at = raw.indexOf('и поэто');
    const range = doc.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + 'и поэто'.length);
    const built = buildMudrecContext({
      range,
      quote: 'и поэто',
      cfi: '2',
      sectionLabel: '',
      toc: [
        {
          label: 'Часть первая',
          cfi: '1',
          subitems: [{ label: 'Письмо двенадцатое', cfi: '2' }],
        },
        { label: 'Часть вторая', cfi: '9' },
      ],
      compareCfi: (item, target) => item.localeCompare(target),
      page: 5,
      totalPages: 400,
      percent: 1.4,
      sectionIndex: 2,
      book: {
        title: chesterfield,
        author: 'RIPOL classic',
        format: 'EPUB',
        originalFilename: 'chesterfield.epub',
      },
      metadata: {
        title: chesterfield,
        author: 'RIPOL classic',
        publisher: 'RIPOL classic',
        published: '2009',
        language: 'ru',
        subject: ['письма', 'воспитание'],
        description: 'Письма к сыну.',
        isbn: '978-5-386-01234-5',
        series: 'Великие книги',
      },
      notes: [
        { type: 'bookmark', text: 'закладка', note: '', updatedAt: 9 },
        { type: 'annotation', text: 'старая', note: 'заметка', updatedAt: 1, deletedAt: 2 },
        { type: 'annotation', text: 'первая', note: 'раз', updatedAt: 2 },
        { type: 'annotation', text: 'вторая', note: '', updatedAt: 3 },
        { type: 'excerpt', text: 'третья', note: 'три', updatedAt: 4 },
        { type: 'annotation', text: 'четвёртая', note: 'четыре', updatedAt: 5 },
        { type: 'annotation', text: 'пятая', note: 'пять', updatedAt: 6 },
        { type: 'annotation', text: 'шестая', note: 'шесть', updatedAt: 7 },
      ],
    });
    expect(built.quote.startsWith('и поэтому')).toBe(true);
    expect(built.quote).not.toContain('\u00AD');
    expect(built.context?.full_quote).toBe(built.quote);
    expect(built.context?.before).toContain('Дорогой мой мальчик!');
    expect(built.context?.after).toContain('Следующий абзац письма.');
    expect(built.context?.chapter).toBe('Письмо двенадцатое');
    expect(built.context?.toc_path).toEqual(['Часть первая', 'Письмо двенадцатое']);
    expect(built.context?.section_heading).toContain('Лондон, 15 октября 1748 г.');
    expect(built.context?.section_heading).toContain('Дорогой мой мальчик!');
    expect(built.context?.book_meta?.author_guess).toBe('Честерфилд Ф.Д.C.');
    expect(built.context?.book_meta?.identifiers).toContain('978-5-386-01234-5');
    expect(built.context?.book_meta?.format).toBe('EPUB');
    expect(built.context?.book_meta?.filename).toBe('chesterfield.epub');
    expect(built.context?.progress).toEqual({
      page: 5,
      total_pages: 400,
      percent: 1.4,
      section: 3,
    });
    expect(built.context?.recent_highlights).toHaveLength(5);
    expect(built.context?.recent_highlights?.[0]).toEqual({ quote: 'шестая', note: 'шесть' });
    expect(built.context?.recent_highlights?.some((item) => item.quote === 'закладка')).toBe(false);
    expect(tocLabels([], '2', (a, b) => a.localeCompare(b))).toEqual([]);
  });

  it('сбой одного поля не мешает остальным и отправке', () => {
    const built = buildMudrecContext({
      quote: 'фрагмент',
      cfi: 'x',
      compareCfi: () => {
        throw new Error('оглавление сломано');
      },
      toc: [{ label: 'Глава', cfi: 'x' }],
      book: { title: 'Книга', author: 'Автор', format: 'FB2' },
      metadata: { publisher: 'Издательство' },
    });
    expect(built.quote).toBe('фрагмент');
    expect(built.context?.chapter).toBeUndefined();
    expect(built.context?.book_meta?.title).toBe('Книга');
    expect(built.context?.book_meta?.publisher).toBe('Издательство');
  });

  it('склеивает перенос за линейное время, без перебора одних переводов строк', () => {
    expect(joinHyphenBreaks('и поэто-\nму')).toBe('и поэтому');
    expect(joinHyphenBreaks(`и поэто-${'\n'.repeat(40)}му`)).toBe('и поэтому');
    expect(joinHyphenBreaks(`и поэто-${'\n'.repeat(40)} Му`)).toBe(`и поэто-${'\n'.repeat(40)} Му`);
  });

  it('дописывает слово, оборванное переносом на дефисе', () => {
    const doc = mount('<p>и поэто<span>-</span>му дальше по тексту</p>');
    const text = doc.body.querySelector('p')!.firstChild as Text;
    const range = doc.createRange();
    range.setStart(text, 0);
    range.setEnd(text, text.data.length);
    const repaired = repairQuote('и поэто', [range]);
    expect(repaired.quote.startsWith('и поэтому')).toBe(true);
    expect(repaired.full_quote?.startsWith('и поэтому')).toBe(true);
  });
});

describe('запрос к реле', () => {
  it('сохраняет старые поля и добавляет context, заполняя пустую главу', () => {
    const context: MudrecContext = {
      chapter: 'Письмо двенадцатое',
      toc_path: ['Часть первая', 'Письмо двенадцатое'],
      before: 'до',
      after: 'после',
    };
    const request = buildRequest(
      {
        command: 'steelman',
        quote: 'и поэтому',
        thought: '',
        tags: [],
        book: { title: 'Письма', author: 'RIPOL classic' },
        location: { cfi: 'epubcfi(/6/10)', chapter: '', page: 5, percent: 1.4 },
        context,
      },
      {
        now: () => new Date('2026-12-04T20:00:00.000Z'),
        requestId: () => '11111111-1111-4111-8111-111111111111',
      },
    );
    expect(request.command).toBe('Стальной человек');
    expect(request.quote).toBe('и поэтому');
    expect(request.location.chapter).toBe('Письмо двенадцатое');
    expect(request.location.cfi).toBe('epubcfi(/6/10)');
    expect(request.context).toEqual(context);
    expect(request.image).toBeUndefined();
  });

  it('пускает пустую цитату, если приложено изображение', () => {
    const request = buildRequest(
      {
        command: 'explain_simple',
        quote: '',
        thought: '',
        tags: [],
        book: { title: 'Книга', author: '' },
        location: { cfi: '', chapter: '', page: null, percent: null },
        image: {
          mime: 'image/jpeg',
          data: 'abc',
          width: 10,
          height: 10,
          kind: 'figure',
          alt: '',
        },
      },
      { now: () => new Date('2026-12-04T20:00:00.000Z'), requestId: () => 'id' },
    );
    expect(request.quote).toBe('');
    expect(request.image?.kind).toBe('figure');
  });

  it('оставляет пять последних заметок этой книги', () => {
    const notes = recentHighlights([
      { type: 'notebook', text: 'дневник', note: 'файл', updatedAt: 100 },
      { type: 'annotation', text: 'мысль', note: 'моя', updatedAt: 3 },
    ]);
    expect(notes).toEqual([{ quote: 'мысль', note: 'моя' }]);
  });
});
