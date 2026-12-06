/** Прямоугольник в координатах окна. */
export interface MudrecBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const overlaps = (a: MudrecBox, b: MudrecBox): boolean =>
  a.left < b.left + b.width &&
  a.left + a.width > b.left &&
  a.top < b.top + b.height &&
  a.top + a.height > b.top;

const fits = (
  left: number,
  top: number,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin: number,
): boolean =>
  left >= margin &&
  top >= margin &&
  left + menu.width <= viewport.width - margin &&
  top + menu.height <= viewport.height - margin;

/**
 * Окно инструментов вплотную к выделению: снизу, сверху, справа или слева.
 * В край окна не вылезает и само выделение не закрывает.
 */
export const placeMudrecMenu = (
  selection: MudrecBox,
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 8,
): { left: number; top: number } => {
  const margin = 8;
  const maxLeft = Math.max(margin, viewport.width - menu.width - margin);
  const maxTop = Math.max(margin, viewport.height - menu.height - margin);
  const clamp = (left: number, top: number) => ({
    left: Math.min(Math.max(margin, left), maxLeft),
    top: Math.min(Math.max(margin, top), maxTop),
  });
  const candidates = [
    { left: selection.left, top: selection.top + selection.height + gap },
    { left: selection.left, top: selection.top - menu.height - gap },
    { left: selection.left + selection.width + gap, top: selection.top },
    { left: selection.left - menu.width - gap, top: selection.top },
  ];
  for (const raw of candidates) {
    if (!fits(raw.left, raw.top, menu, viewport, margin)) continue;
    const box = { left: raw.left, top: raw.top, width: menu.width, height: menu.height };
    if (!overlaps(box, selection)) return { left: raw.left, top: raw.top };
  }
  let placed = clamp(candidates[0]?.left ?? margin, candidates[0]?.top ?? margin);
  if (overlaps({ ...placed, width: menu.width, height: menu.height }, selection)) {
    placed = clamp(selection.left, selection.top - menu.height - gap);
  }
  if (overlaps({ ...placed, width: menu.width, height: menu.height }, selection)) {
    placed = clamp(selection.left + selection.width + gap, selection.top);
  }
  return placed;
};

/** Прямоугольник выделения из iframe переводится в координаты окна. */
export const boxInWindow = (rect: MudrecBox, frame: MudrecBox | null): MudrecBox => ({
  left: rect.left + (frame?.left ?? 0),
  top: rect.top + (frame?.top ?? 0),
  width: rect.width,
  height: rect.height,
});

export const selectionBoxFromRange = (range: Range): MudrecBox | null => {
  const rect = range.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return null;
  const frame = range.startContainer.ownerDocument?.defaultView?.frameElement;
  const frameRect = frame?.getBoundingClientRect();
  return boxInWindow(
    { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    frameRect
      ? {
          left: frameRect.left,
          top: frameRect.top,
          width: frameRect.width,
          height: frameRect.height,
        }
      : null,
  );
};
