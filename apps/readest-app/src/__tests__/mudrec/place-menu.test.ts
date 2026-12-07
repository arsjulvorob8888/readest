import { describe, expect, it } from 'vitest';

import { boxInWindow, placeMudrecMenu, type MudrecBox } from '@/mudrec/placeMenu';

const menu = { width: 280, height: 360 };
const viewport = { width: 1280, height: 800 };

const overlaps = (a: MudrecBox, b: { left: number; top: number; width: number; height: number }) =>
  a.left < b.left + b.width &&
  a.left + a.width > b.left &&
  a.top < b.top + b.height &&
  a.top + a.height > b.top;

describe('окно Мудреца у выделения', () => {
  it('встаёт под выделением слева, а не у правого края экрана', () => {
    const selection = { left: 24, top: 180, width: 220, height: 28 };
    const placed = placeMudrecMenu(selection, menu, viewport);
    expect(placed.left).toBe(selection.left);
    expect(placed.top).toBe(selection.top + selection.height + 8);
    expect(placed.left).toBeLessThan(400);
    expect(overlaps(selection, { ...placed, ...menu })).toBe(false);
  });

  it('если снизу нет места, встаёт над выделением', () => {
    const selection = { left: 40, top: 700, width: 180, height: 32 };
    const placed = placeMudrecMenu(selection, menu, viewport);
    expect(placed.top + menu.height).toBeLessThanOrEqual(selection.top);
    expect(overlaps(selection, { ...placed, ...menu })).toBe(false);
  });

  it('у правого края не вылезает из окна и не закрывает выделение', () => {
    const selection = { left: 1080, top: 200, width: 160, height: 24 };
    const placed = placeMudrecMenu(selection, menu, viewport);
    expect(placed.left).toBeGreaterThanOrEqual(8);
    expect(placed.left + menu.width).toBeLessThanOrEqual(viewport.width - 8);
    expect(placed.top + menu.height).toBeLessThanOrEqual(viewport.height - 8);
    expect(overlaps(selection, { ...placed, ...menu })).toBe(false);
  });

  it('сдвигает прямоугольник из iframe на положение кадра', () => {
    expect(
      boxInWindow(
        { left: 12, top: 30, width: 80, height: 16 },
        { left: 48, top: 120, width: 400, height: 700 },
      ),
    ).toEqual({ left: 60, top: 150, width: 80, height: 16 });
  });
});
