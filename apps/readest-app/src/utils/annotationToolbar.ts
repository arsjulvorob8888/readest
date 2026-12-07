import type { AnnotationToolbarItem, AnnotationToolType } from '@/types/annotator';
import { BookFormat, FIXED_LAYOUT_FORMATS } from '@/types/book';

// Proofread rewrites the rendered text through the content transformers, which
// every reflowable format runs (Markdown wires the same pipeline in utils/md.ts
// without an EPUB conversion). Only the fixed-layout formats are out: they
// render pages, not text. The toolbar button used to require EPUB, the sole
// format the feature shipped for (#2725).
export const supportsProofread = (format: BookFormat | undefined): boolean =>
  !!format && !FIXED_LAYOUT_FORMATS.has(format);

// Canonical order of every annotation tool. Kept in sync with
// `annotationToolButtons` in AnnotationTools.tsx (asserted by a unit test).
export const ALL_ANNOTATION_TOOL_TYPES: AnnotationToolType[] = [
  'copy',
  'copylink',
  'highlight',
  'annotate',
  'search',
  'dictionary',
  'contextdictionary',
  'xray',
  'systemdictionary',
  'vocabulary',
  'translate',
  'tts',
  'proofread',
  'share',
  'shareqr',
  'quotecard',
];

// Default toolbar: copy, note, dictionary, translate, proofread.
// Highlight, search and read-aloud stay in the Available tray, so the colour
// row and the other entry points still work when a reader puts them back.
// 'share' starts hidden in the Available tray per the #4014 design, and
// 'copylink' is opt-in the same way (#5452) — a niche action most readers
// never need, reachable by adding it in Customize Toolbar. So is
// 'contextdictionary', which asks the AI alone and spends the user's tokens
// (#7497), and 'xray', which asks the X-Ray alone, and 'systemdictionary', which hands the word to the OS Look Up
// while Dictionary keeps the in-app dictionaries (#6728), and 'vocabulary', which
// saves the word to the vocabulary list without opening the dictionary.
export const DEFAULT_ANNOTATION_TOOLBAR_ITEMS: AnnotationToolType[] = [
  'copy',
  'annotate',
  'dictionary',
  'translate',
  'proofread',
];

// What the popup showed before highlight, search and speak left the default.
// A saved copy of that list is read as the new default; a customised list is kept.
const LEGACY_DEFAULT_ANNOTATION_TOOLBAR: AnnotationToolbarItem[] = [
  'copy',
  'highlight',
  'annotate',
  'search',
  'dictionary',
  'translate',
  'tts',
  'proofread',
];

const isLegacyDefaultToolbar = (items: AnnotationToolbarItem[]): boolean =>
  items.length === LEGACY_DEFAULT_ANNOTATION_TOOLBAR.length &&
  items.every((item, index) => item === LEGACY_DEFAULT_ANNOTATION_TOOLBAR[index]);

const isTool = (item: AnnotationToolbarItem): item is AnnotationToolType => item !== 'separator';

// Drop unknown entries and repeated tools (separators may repeat); fall back to
// the default when unset (a pre-existing per-book config may not carry the
// field yet). An older app drops the separators as unknown entries.
const sanitize = (items: AnnotationToolbarItem[] | undefined): AnnotationToolbarItem[] => {
  const source = !items || isLegacyDefaultToolbar(items) ? DEFAULT_ANNOTATION_TOOLBAR_ITEMS : items;
  const seen = new Set<AnnotationToolType>();
  const out: AnnotationToolbarItem[] = [];
  for (const item of source) {
    if (!isTool(item)) {
      out.push(item);
    } else if (ALL_ANNOTATION_TOOL_TYPES.includes(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
};

// Share needs a share sheet, and the system dictionary tool the macOS, iOS or
// Android handoff: elsewhere neither is offered.
const isOffered = (type: AnnotationToolType, canShare: boolean, canLookUpSystem: boolean) =>
  (canShare || type !== 'share') && (canLookUpSystem || type !== 'systemdictionary');

// The toolbar as arranged, separators included, less the tools not offered here.
export const getToolbarItems = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): AnnotationToolbarItem[] =>
  sanitize(items).filter((item) => !isTool(item) || isOffered(item, canShare, canLookUpSystem));

// Visible tools to render in the live selection toolbar, in order.
export const getToolbarToolTypes = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): AnnotationToolType[] => getToolbarItems(items, canShare, canLookUpSystem).filter(isTool);

export type SelectionPopupTail = 'diary' | 'mudrec';

// Icon tools, then «В дневник», then «Мудрец». The two tails are not toolbar
// settings: they stay on the popup whichever tools the reader picked.
export const selectionPopupActions = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): Array<AnnotationToolType | SelectionPopupTail> => [
  ...getToolbarToolTypes(items, canShare, canLookUpSystem),
  'diary',
  'mudrec',
];

// The tools drawn with a separator before them. A separator with no tool on
// one side, at either end of the toolbar, draws nothing, and a run of them
// draws one.
export const getToolbarGroupStarts = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): Set<AnnotationToolType> => {
  const shown = getToolbarItems(items, canShare, canLookUpSystem);
  return new Set(
    shown
      .filter(isTool)
      .filter((type, index) => index > 0 && shown[shown.indexOf(type) - 1] === 'separator'),
  );
};

const sameToolSet = (
  toolTypes: AnnotationToolType[],
  expected: readonly AnnotationToolType[],
): boolean => {
  if (toolTypes.length !== expected.length) return false;
  const seen = new Set(toolTypes);
  return expected.every((type) => seen.has(type));
};

// One-tap highlighting (#5983): the style/color strip shows as soon as text is
// selected. The Highlight button is off the default bar, but the strip stays:
// a reader still picks a colour without that icon. A customised bar that left
// Highlight out hides the strip. A popup-window selection without a CFI
// (synthesized footnote text) can't anchor a highlight and keeps the plain
// bar; an already-annotated selection always gets the strip.
export const shouldShowHighlightOptions = (
  toolTypes: AnnotationToolType[],
  selection: { annotated?: boolean; popup?: boolean; cfi?: string } | null,
): boolean => {
  if (!selection) return false;
  if (selection.annotated) return true;
  if (selection.popup && !selection.cfi) return false;
  return (
    toolTypes.includes('highlight') || sameToolSet(toolTypes, DEFAULT_ANNOTATION_TOOLBAR_ITEMS)
  );
};

// Hidden tools (the "Available" tray), in canonical order.
export const getAvailableToolTypes = (
  items: AnnotationToolbarItem[] | undefined,
  canShare: boolean,
  canLookUpSystem = false,
): AnnotationToolType[] => {
  const visible = new Set(sanitize(items));
  return ALL_ANNOTATION_TOOL_TYPES.filter(
    (type) => !visible.has(type) && isOffered(type, canShare, canLookUpSystem),
  );
};

// Add `type` to the visible list at `atIndex` (default: end). No-op if present.
export const addToolToToolbar = <T extends string>(
  visible: T[],
  type: T,
  atIndex?: number,
): T[] => {
  if (visible.includes(type)) return visible;
  const next = [...visible];
  next.splice(atIndex ?? next.length, 0, type);
  return next;
};

// Remove `type` from the visible list. No-op if absent.
export const removeToolFromToolbar = <T extends string>(visible: T[], type: T): T[] =>
  visible.filter((type_) => type_ !== type);

// Move `fromType` to where `toType` currently sits within the visible list.
export const reorderToolbar = <T extends string>(visible: T[], fromType: T, toType: T): T[] => {
  const from = visible.indexOf(fromType);
  const to = visible.indexOf(toType);
  if (from < 0 || to < 0 || from === to) return visible;
  const next = [...visible];
  const spliced = next.splice(from, 1);
  next.splice(to, 0, spliced[0]!);
  return next;
};

// The selection toolbar's 32px tools and its 8px padding. Rows of even length
// hold the tools that don't fit `maxWidth`, which used to scroll out of sight
// with no scrollbar (#8013).
export const getToolbarGrid = (count: number, maxWidth: number) => {
  const perRow = Math.max(1, Math.floor((maxWidth - 16) / 32));
  const rows = Math.max(1, Math.ceil(count / perRow));
  return { rows, columns: Math.ceil(count / rows) };
};

// The «Мудрец» text button: text-xs semibold «Мудрец» is 48px on Inter, plus
// px-2 (16px). Four extra pixels absorb subpixel rounding so the word is not
// clipped when the popup is sized to this slot.
export const MUDREC_LABEL_BUTTON = 68;

export interface SelectionToolbarLayout {
  width: number;
  height: number;
  rows: number;
  columns: number;
  showMudrecLabel: boolean;
}

// The selection toolbar appends «Мудрец» after the icon tools. Icon slots are
// 32px and do not shrink, and the bar used to be sized only for those icons,
// so the label was cut off by a hidden horizontal scroll («Муд») and, once the
// tools wrapped, the extra button landed on the color swatches.
export const getSelectionToolbarLayout = ({
  toolCount,
  separatorCount,
  separatorSize,
  maxPopupWidth,
  windowMaxWidth,
  toolPitch,
  rowHeight,
  highlightMinWidth,
  allowLabel,
}: {
  toolCount: number;
  separatorCount: number;
  separatorSize: number;
  maxPopupWidth: number;
  windowMaxWidth: number;
  toolPitch: number;
  rowHeight: number;
  highlightMinWidth: number;
  allowLabel: boolean;
}): SelectionToolbarLayout => {
  const sizeFor = (count: number) => {
    const grid = getToolbarGrid(count, maxPopupWidth);
    const separators = grid.rows > 1 ? 0 : separatorCount * separatorSize;
    const width = Math.min(
      Math.max(Math.max(grid.columns, 1) * toolPitch + separators, highlightMinWidth),
      Math.min(maxPopupWidth, windowMaxWidth),
    );
    return { ...grid, width };
  };
  const iconsOnly = sizeFor(toolCount);
  const withLabel = Math.max(iconsOnly.width + MUDREC_LABEL_BUTTON, highlightMinWidth);
  // One row has room to grow up to the window, so the word stays intact and
  // the icon buttons keep the spacing they already had.
  if (allowLabel && iconsOnly.rows === 1 && withLabel <= windowMaxWidth) {
    return {
      width: withLabel,
      height: rowHeight,
      rows: 1,
      columns: toolCount + 1,
      showMudrecLabel: true,
    };
  }
  const withIcon = sizeFor(toolCount + 1);
  return {
    width: withIcon.width,
    height: rowHeight * withIcon.rows,
    rows: withIcon.rows,
    columns: withIcon.columns,
    showMudrecLabel: false,
  };
};
