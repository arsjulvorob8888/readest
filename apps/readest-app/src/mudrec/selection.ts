const SELECTABLE = '[data-mudrec-selectable]';

const elementOf = (node: Node | null): Element | null => {
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
};

const nodeInMudrecSelectable = (node: Node | null): boolean =>
  !!elementOf(node)?.closest(SELECTABLE);

/**
 * Выделение лежит в цитате или ответе карточки. Ctrl+C тогда отдаём
 * вебвью: иначе шорткат книги записывает в буфер пассаж книги.
 */
export const copyBelongsToMudrecCard = (selection: Selection | null): boolean => {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  if (!selection.toString().trim()) return false;
  return (
    nodeInMudrecSelectable(selection.anchorNode) && nodeInMudrecSelectable(selection.focusNode)
  );
};

/** Текст и id карточки, если оба края выделения внутри одной карточки. */
export const readMudrecCardSelection = (): { requestId: string; text: string } | null => {
  const selection = typeof window === 'undefined' ? null : window.getSelection();
  if (!copyBelongsToMudrecCard(selection) || !selection) return null;
  const anchorCard = elementOf(selection.anchorNode)?.closest('[data-request-id]');
  const focusCard = elementOf(selection.focusNode)?.closest('[data-request-id]');
  if (!anchorCard || anchorCard !== focusCard) return null;
  const requestId = anchorCard.getAttribute('data-request-id');
  const text = selection.toString().trim();
  if (!requestId || !text) return null;
  return { requestId, text };
};
