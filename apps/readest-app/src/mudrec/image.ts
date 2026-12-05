import type { MudrecImage } from './types';

/** Длинная сторона картинки в запросе. */
export const MUDREC_IMAGE_LONG_SIDE = 1600;
/** Длина поля data (base64), не байты файла. */
export const MUDREC_IMAGE_BASE64_MAX = 400 * 1024;
const THUMB_SIDE = 480;

export const fitDimensions = (
  width: number,
  height: number,
  longSide = MUDREC_IMAGE_LONG_SIDE,
): { width: number; height: number } => {
  const safeW = Math.max(1, Math.round(width) || 1);
  const safeH = Math.max(1, Math.round(height) || 1);
  const max = Math.max(safeW, safeH);
  if (max <= longSide) return { width: safeW, height: safeH };
  const scale = longSide / max;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
};

const jpegData = (canvas: HTMLCanvasElement, quality: number): string => {
  const url = canvas.toDataURL('image/jpeg', quality);
  const comma = url.indexOf(',');
  return comma >= 0 ? url.slice(comma + 1) : '';
};

const paint = (
  source: CanvasImageSource,
  width: number,
  height: number,
  sourceWidth: number,
  sourceHeight: number,
): HTMLCanvasElement | null => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, sourceWidth, sourceHeight, 0, 0, width, height);
  return canvas;
};

const encodePainted = (
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  kind: MudrecImage['kind'],
  alt?: string,
): MudrecImage | undefined => {
  let box = fitDimensions(sourceWidth, sourceHeight);
  let data = '';
  for (let shrink = 0; shrink < 4 && !data; shrink++) {
    const canvas = paint(source, box.width, box.height, sourceWidth, sourceHeight);
    if (!canvas) return undefined;
    let quality = 0.82;
    let encoded = jpegData(canvas, quality);
    while (encoded.length > MUDREC_IMAGE_BASE64_MAX && quality > 0.4) {
      quality = Math.round((quality - 0.12) * 100) / 100;
      encoded = jpegData(canvas, quality);
    }
    if (encoded && encoded.length <= MUDREC_IMAGE_BASE64_MAX) data = encoded;
    else
      box = fitDimensions(box.width, box.height, Math.round(Math.max(box.width, box.height) * 0.7));
  }
  if (!data) return undefined;
  const thumbBox = fitDimensions(sourceWidth, sourceHeight, THUMB_SIDE);
  const thumbCanvas = paint(source, thumbBox.width, thumbBox.height, sourceWidth, sourceHeight);
  const thumb = thumbCanvas ? jpegData(thumbCanvas, 0.6) : '';
  const image: MudrecImage = {
    mime: 'image/jpeg',
    data,
    width: box.width,
    height: box.height,
    kind,
    ...(alt?.trim() ? { alt: alt.trim() } : {}),
  };
  if (thumb && thumb.length < data.length) image.thumb = thumb;
  return image;
};

const loadSource = async (
  blob: Blob,
): Promise<{ source: CanvasImageSource; width: number; height: number } | null> => {
  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(blob);
      return { source: bitmap, width: bitmap.width, height: bitmap.height };
    }
  } catch {
    // Ниже — через Image.
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image'));
      el.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
};

export const encodeBlob = async (
  blob: Blob,
  kind: MudrecImage['kind'],
  alt?: string,
): Promise<MudrecImage | undefined> => {
  try {
    const loaded = await loadSource(blob);
    if (!loaded?.width || !loaded.height) return undefined;
    const image = encodePainted(loaded.source, loaded.width, loaded.height, kind, alt);
    if (loaded.source instanceof ImageBitmap) loaded.source.close();
    return image;
  } catch {
    return undefined;
  }
};

export const encodeCanvas = (
  canvas: HTMLCanvasElement,
  kind: MudrecImage['kind'],
  alt?: string,
): MudrecImage | undefined => {
  try {
    if (!canvas.width || !canvas.height) return undefined;
    return encodePainted(canvas, canvas.width, canvas.height, kind, alt);
  } catch {
    return undefined;
  }
};

const pageCanvases = (doc: Document): HTMLCanvasElement[] =>
  [...doc.querySelectorAll('canvas')].filter(
    (node): node is HTMLCanvasElement =>
      node instanceof HTMLCanvasElement && node.width > 0 && node.height > 0,
  );

const dominantImage = (doc: Document): HTMLImageElement | null => {
  const viewW = doc.documentElement?.clientWidth || doc.body?.clientWidth || 0;
  const viewH = doc.documentElement?.clientHeight || doc.body?.clientHeight || 0;
  const view = viewW * viewH;
  if (!view) return null;
  let best: HTMLImageElement | null = null;
  let bestArea = 0;
  for (const img of doc.querySelectorAll('img')) {
    const rect = img.getBoundingClientRect();
    const area = Math.max(0, rect.width) * Math.max(0, rect.height);
    if (area > bestArea) {
      best = img;
      bestArea = area;
    }
  }
  return best && bestArea / view >= 0.35 ? best : null;
};

const snapshotDocument = async (doc: Document): Promise<Blob | null> => {
  const body = doc.body;
  if (!body) return null;
  const width = Math.max(1, Math.round(body.clientWidth || body.scrollWidth));
  const height = Math.max(1, Math.round(body.clientHeight || body.scrollHeight));
  if (width < 8 || height < 8) return null;
  const markup = new XMLSerializer().serializeToString(body);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<foreignObject width="100%" height="100%">` +
    `<div xmlns="http://www.w3.org/1999/xhtml">${markup}</div>` +
    `</foreignObject></svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = setTimeout(() => reject(new Error('snapshot')), 1500);
      el.onload = () => {
        clearTimeout(timer);
        resolve(el);
      };
      el.onerror = () => {
        clearTimeout(timer);
        reject(new Error('snapshot'));
      };
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.82),
    );
    return blob;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
};

export const capturePageImage = async (options: {
  doc?: Document | null;
  sectionIndex?: number;
  getPageThumbnail?: (index: number, maxSize: number) => Promise<Blob | null>;
  alt?: string;
}): Promise<MudrecImage | undefined> => {
  const doc = options.doc ?? null;
  try {
    if (doc) {
      const canvas = pageCanvases(doc).sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (canvas) {
        const encoded = encodeCanvas(canvas, 'page', options.alt);
        if (encoded) return encoded;
      }
      const image = dominantImage(doc);
      if (image?.src) {
        const blob = await fetch(image.src)
          .then((res) => res.blob())
          .catch(() => null);
        if (blob) {
          const encoded = await encodeBlob(blob, 'page', options.alt || image.alt);
          if (encoded) return encoded;
        }
      }
    }
    if (options.getPageThumbnail && typeof options.sectionIndex === 'number') {
      const blob = await options.getPageThumbnail(options.sectionIndex, MUDREC_IMAGE_LONG_SIDE);
      if (blob) {
        const encoded = await encodeBlob(blob, 'page', options.alt);
        if (encoded) return encoded;
      }
    }
    if (doc) {
      const shot = await snapshotDocument(doc);
      if (shot) return encodeBlob(shot, 'page', options.alt);
    }
  } catch {
    return undefined;
  }
  return undefined;
};

/** Подпись картинки: figcaption, alt или заголовок svg. */
export const imageCaption = (target: EventTarget | null): string => {
  const el = target instanceof Element ? target : null;
  if (!el) return '';
  const img = el.closest('img');
  if (img) {
    const caption = img.closest('figure')?.querySelector('figcaption')?.textContent ?? '';
    return (caption || img.getAttribute('alt') || img.getAttribute('title') || '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const svg = el.closest('svg');
  if (!svg) return '';
  const caption = svg.closest('figure')?.querySelector('figcaption')?.textContent ?? '';
  const title = svg.querySelector('title')?.textContent ?? '';
  return (caption || title || svg.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
};

/** Векторный рисунок без <image>: исходный svg, jpeg сожмёт отправка. */
export const svgBlobLoader = (target: EventTarget | null): (() => Promise<Blob>) | null => {
  const el = target instanceof Element ? target : null;
  const svg = el?.closest('svg');
  if (!svg || svg.querySelector('image')) return null;
  return async () => {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    return new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' });
  };
};
