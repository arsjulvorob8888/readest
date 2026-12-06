import { joinHyphenBreaks } from './context';

/** Склеивает куски цитаты. Перенос «жес- / токой» и мягкий дефис становятся одним словом. */
export const stitchQuotes = (pieces: string[]): string => {
  const parts = pieces.map((piece) => piece.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  let joined = parts[0] ?? '';
  for (const part of parts.slice(1)) {
    joined = `${joined} ${part}`;
  }
  return joinHyphenBreaks(joined)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
};
