import React from 'react';

const INLINE = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/g;

const isSafeHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

const renderInline = (text: string, keyPrefix: string): React.ReactNode[] => {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) nodes.push(text.slice(last, at));
    const token = match[0];
    const key = `${keyPrefix}-${index}`;
    index += 1;
    if (token.startsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      nodes.push(
        <code key={key} className='rounded px-1' style={{ background: 'rgba(120,80,20,0.08)' }}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const linkText = link?.[1];
      const linkUrl = link?.[2];
      if (linkText && linkUrl && isSafeHttpUrl(linkUrl)) {
        nodes.push(
          <a key={key} href={linkUrl} rel='noreferrer noopener' target='_blank'>
            {linkText}
          </a>,
        );
      } else if (linkText) {
        nodes.push(<span key={key}>{linkText}</span>);
      } else {
        nodes.push(token);
      }
    }
    last = at + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
};

type Block =
  | { type: 'h'; level: number; text: string }
  | { type: 'p'; text: string }
  | { type: 'quote'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; start: number; items: string[] };

const ORDERED_ITEM = /^(\d+)\.\s+(.*)$/;

const orderedItem = (line: string): { number: number; text: string } | null => {
  const match = ORDERED_ITEM.exec(line);
  const raw = match?.[1];
  if (!raw) return null;
  return { number: Number.parseInt(raw, 10), text: match?.[2] ?? '' };
};

const parseBlocks = (source: string): Block[] => {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'h', level: heading[1]!.length, text: heading[2]! });
      index += 1;
      continue;
    }
    if (line.startsWith('> ')) {
      const quote: string[] = [];
      while (index < lines.length && (lines[index] ?? '').startsWith('> ')) {
        quote.push((lines[index] ?? '').slice(2));
        index += 1;
      }
      blocks.push({ type: 'quote', text: quote.join(' ') });
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^[-*]\s+/, ''));
        index += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }
    const ordered = orderedItem(line);
    if (ordered) {
      const start = ordered.number;
      const items = [ordered.text];
      index += 1;
      while (index < lines.length) {
        const current = lines[index] ?? '';
        const nextItem = orderedItem(current);
        if (nextItem) {
          items.push(nextItem.text);
          index += 1;
          continue;
        }
        if (current.trim()) break;
        // Пустая строка между «1.» и «2.» не начинает новый список: иначе каждый
        // <ol> снова считает с единицы.
        let look = index + 1;
        while (look < lines.length && !(lines[look] ?? '').trim()) look += 1;
        if (!orderedItem(lines[look] ?? '')) break;
        index = look;
      }
      blocks.push({ type: 'ol', start, items });
      continue;
    }
    const paragraph: string[] = [line];
    index += 1;
    while (
      index < lines.length &&
      (lines[index] ?? '').trim() &&
      !/^(#{1,3})\s+/.test(lines[index] ?? '') &&
      !(lines[index] ?? '').startsWith('> ') &&
      !/^[-*]\s+/.test(lines[index] ?? '') &&
      !/^\d+\.\s+/.test(lines[index] ?? '')
    ) {
      paragraph.push(lines[index] ?? '');
      index += 1;
    }
    blocks.push({ type: 'p', text: paragraph.join(' ') });
  }
  return blocks;
};

/** Markdown только через текстовые узлы React: HTML из ответа не становится разметкой. */
export const SafeMarkdown: React.FC<{ source: string }> = ({ source }) => {
  const blocks = parseBlocks(source);
  return (
    <div className='mudrec-markdown space-y-2'>
      {blocks.map((block, index) => {
        const key = `b-${index}`;
        if (block.type === 'h') {
          const className = 'font-semibold';
          if (block.level === 1)
            return (
              <h3 key={key} className={className}>
                {renderInline(block.text, key)}
              </h3>
            );
          if (block.level === 2)
            return (
              <h4 key={key} className={className}>
                {renderInline(block.text, key)}
              </h4>
            );
          return (
            <h5 key={key} className={className}>
              {renderInline(block.text, key)}
            </h5>
          );
        }
        if (block.type === 'quote') {
          return (
            <blockquote key={key} className='border-base-content/30 border-s-2 ps-2'>
              {renderInline(block.text, key)}
            </blockquote>
          );
        }
        if (block.type === 'ul') {
          return (
            <ul key={key} className='list-disc ps-5'>
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`}>{renderInline(item, `${key}-${itemIndex}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ol') {
          return (
            <ol key={key} start={block.start} className='list-decimal ps-5'>
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`}>{renderInline(item, `${key}-${itemIndex}`)}</li>
              ))}
            </ol>
          );
        }
        return <p key={key}>{renderInline(block.text, key)}</p>;
      })}
    </div>
  );
};
