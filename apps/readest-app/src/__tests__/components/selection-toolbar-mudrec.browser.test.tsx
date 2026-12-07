/**
 * «Мудрец» на панели выделения: подпись целиком, когда строка может
 * вырасти, и значок с подсказкой, когда окно узкое. Кружки цвета не
 * пересекают значки инструментов и кнопки стиля.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

let responsiveScale = 1;

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    isDarkMode: document.documentElement.dataset['theme']?.endsWith('dark') ?? false,
  }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {
      globalReadSettings: {
        highlightStyle: 'highlight' as const,
        highlightStyles: { highlight: 'yellow', underline: 'red', squiggly: 'blue' },
        customHighlightColors: {} as Record<string, string>,
        userHighlightColors: [],
        defaultHighlightLabels: {},
      },
      globalViewSettings: { isEink: false, isColorEink: false },
    },
  }),
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n * responsiveScale,
  useDefaultIconSize: () => 20,
}));

vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: () => {},
}));

vi.mock('@/helpers/settings', () => ({
  saveSysSettings: vi.fn(),
}));

vi.mock('@/app/reader/utils/annotatorUtil', () => ({
  getHighlightColorLabel: () => undefined,
  decideNoteBubbleTransition: () => 'none',
  applyNoteBubbleTransition: () => {},
}));

import { PiNotebook } from 'react-icons/pi';
import AnnotationPopup from '@/app/reader/components/annotator/AnnotationPopup';
import { annotationToolButtons } from '@/app/reader/components/annotator/AnnotationTools';
import MudrecMenuIcon from '@/mudrec/ui/MudrecMenuIcon';
import { DEFAULT_ANNOTATION_TOOLBAR_ITEMS } from '@/utils/annotationToolbar';
import { getSelectionToolbarLayout } from '@/utils/annotationToolbar';

const allTools = annotationToolButtons.map(({ type, label, Icon }) => ({
  type,
  tooltipText: label,
  Icon,
  onClick: () => {},
}));
const defaultTools = allTools.filter((button) =>
  DEFAULT_ANNOTATION_TOOLBAR_ITEMS.includes(button.type),
);

const layoutFor = (toolCount: number, windowWidth: number) => {
  const scale = windowWidth <= 1024 ? 1.25 : 1;
  responsiveScale = scale;
  const windowMaxWidth = windowWidth - 20;
  const compact = toolCount + 1 <= 4;
  const gap = compact ? 4 : 8;
  const strip = compact ? 100 : 122;
  return getSelectionToolbarLayout({
    toolCount,
    separatorCount: 0,
    separatorSize: 12 * scale,
    maxPopupWidth: Math.min(300 * scale, windowMaxWidth),
    windowMaxWidth,
    toolPitch: 44 * scale,
    rowHeight: 44 * scale,
    highlightMinWidth: (90 + strip + 3 * gap) * scale,
    allowLabel: true,
  });
};

const intersects = (a: DOMRect, b: DOMRect) =>
  a.left < b.right - 0.5 &&
  a.right > b.left + 0.5 &&
  a.top < b.bottom - 0.5 &&
  a.bottom > b.top + 0.5;

const renderBar = (
  source: typeof allTools,
  windowWidth: number,
  theme: 'default-light' | 'default-dark',
  dir: 'up' | 'down' = 'up',
) => {
  const layout = layoutFor(source.length + 1, windowWidth);
  const buttons = [
    ...source,
    { tooltipText: 'В дневник', Icon: PiNotebook, onClick: () => {} },
    {
      tooltipText: 'Мудрец',
      label: layout.showMudrecLabel ? 'Мудрец' : undefined,
      Icon: MudrecMenuIcon,
      onClick: () => {},
    },
  ];
  document.documentElement.dataset['theme'] = theme;
  const offset = 80;
  const { container } = render(
    <div
      data-theme={theme}
      style={{
        position: 'relative',
        width: Math.max(layout.width + 40, 420),
        height: layout.height + 160,
        background: theme.endsWith('dark') ? '#1c1917' : '#f4efe4',
      }}
    >
      <AnnotationPopup
        bookKey='test'
        isVertical={false}
        buttons={buttons}
        notes={[]}
        position={{ dir, point: { x: 8, y: offset } }}
        trianglePosition={{
          dir,
          point: { x: 8 + layout.width / 2, y: dir === 'up' ? offset + layout.height : offset },
        }}
        highlightOptionsVisible
        selectedStyle='highlight'
        selectedColor='yellow'
        popupWidth={layout.width}
        popupHeight={layout.height}
        toolbarColumns={layout.rows > 1 ? layout.columns : undefined}
        onHighlight={() => {}}
        onDismiss={() => {}}
      />
    </div>,
  );
  return { container, layout };
};

const geometry = (container: HTMLElement) => {
  const popup = container.querySelector('#popup-container')!.getBoundingClientRect();
  const mudrec = container.querySelector('button[aria-label="Мудрец"]') as HTMLElement;
  const word = mudrec.querySelector('span');
  const textRect = (() => {
    if (!word) return null;
    const range = document.createRange();
    range.selectNodeContents(word);
    return range.getBoundingClientRect();
  })();
  const toolRects = [...container.querySelectorAll('.selection-buttons button')].map((el) =>
    el.getBoundingClientRect(),
  );
  const styleRects = [...container.querySelectorAll('.highlight-options button')]
    .filter((el) => !(el.getAttribute('aria-label') ?? '').includes('color'))
    .map((el) => el.getBoundingClientRect());
  const colorRects = [...container.querySelectorAll('.highlight-options button')]
    .filter((el) => (el.getAttribute('aria-label') ?? '').includes('color'))
    .map((el) => el.getBoundingClientRect());
  let colorHits = 0;
  for (const color of colorRects) {
    for (const icon of [...toolRects, ...styleRects]) {
      if (intersects(color, icon)) colorHits += 1;
    }
  }
  let toolHits = 0;
  for (let i = 0; i < toolRects.length; i++) {
    const tool = toolRects[i]!;
    const inside =
      tool.left >= popup.left - 0.5 &&
      tool.right <= popup.right + 0.5 &&
      tool.top >= popup.top - 0.5 &&
      tool.bottom <= popup.bottom + 0.5;
    if (!inside) toolHits += 1;
    for (let j = i + 1; j < toolRects.length; j++) {
      if (intersects(tool, toolRects[j]!)) toolHits += 1;
    }
  }
  const wordInside =
    textRect !== null &&
    textRect.left >= popup.left - 0.5 &&
    textRect.right <= popup.right + 0.5 &&
    textRect.width + 0.5 >= (word?.scrollWidth ?? 0);
  return { popup, mudrec, word, wordInside, colorHits, toolHits, colors: colorRects.length };
};

beforeAll(async () => {
  await page.viewport(1400, 900);
});

describe('панель выделения с «Мудрец»', () => {
  it('на широком окне показывает «Мудрец» целиком и не накладывает цвета на значки', () => {
    for (const theme of ['default-dark', 'default-light'] as const) {
      const { container, layout } = renderBar(defaultTools, 1280, theme);
      expect(layout.showMudrecLabel).toBe(true);
      const box = geometry(container);
      expect(box.word?.textContent).toBe('Мудрец');
      expect(box.wordInside, theme).toBe(true);
      expect(box.colorHits, theme).toBe(0);
      expect(box.toolHits, theme).toBe(0);
      expect(box.colors).toBe(5);
      cleanup();
    }
  });

  it('на узком окне и при масштабе планшета оставляет значок и не перекрывает кружки', () => {
    // 910 CSS px — окно 1366 при масштабе Windows 150%. 360 — панель уже слова.
    for (const [width, theme] of [
      [910, 'default-dark'],
      [360, 'default-light'],
      [280, 'default-dark'],
    ] as const) {
      const { container, layout } = renderBar(defaultTools, width, theme, 'down');
      const box = geometry(container);
      if (layout.showMudrecLabel) {
        expect(box.word?.textContent).toBe('Мудрец');
        expect(box.wordInside, String(width)).toBe(true);
      } else {
        expect(box.word).toBeNull();
        expect(box.mudrec.querySelector('svg')).toBeTruthy();
      }
      expect(box.colorHits, String(width)).toBe(0);
      expect(box.toolHits, String(width)).toBe(0);
      cleanup();
    }
  });

  it('когда инструменты переносятся, кружки остаются рядом со строками, а не на значках', () => {
    const wrapped = renderBar(allTools.slice(0, 10), 1280, 'default-light', 'down');
    expect(wrapped.layout.showMudrecLabel).toBe(false);
    expect(wrapped.layout.rows).toBe(2);
    const box = geometry(wrapped.container);
    expect(box.colorHits).toBe(0);
    expect(box.toolHits).toBe(0);
    expect(box.word).toBeNull();
    cleanup();
  });
});
