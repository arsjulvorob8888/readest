// Снимает три экрана «Мудрец» в веб-читалке. Сервер и мок реле уже должны быть запущены.
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const epub = path.join(
  root,
  'apps/readest-app/src/__tests__/fixtures/data/sample-alice.epub',
);
const outDir = process.env.MUDREC_SHOTS || '/opt/cursor/artifacts';
const base = process.env.MUDREC_WEB || 'http://127.0.0.1:3000';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US' });
page.setDefaultTimeout(90000);
await page.addInitScript(() => {
  localStorage.setItem('demoBooksFetched', 'true');
  localStorage.setItem('readest-telemetry-decision', 'opt-out');
  localStorage.setItem('readest-telemetry-opt-out', 'true');
});

const warmPaper = async () => {
  const css = `
    html, body { background: #F3E6C8 !important; color: #2C2418 !important; }
    p, div, span, li { font-family: Literata, Georgia, "Noto Serif", serif !important; }
  `;
  await page.addStyleTag({
    content: `
      body, .foliate-viewer { background: #F3E4C4 !important; }
    `,
  }).catch(() => {});
  for (const frame of page.frames()) {
    await frame
      .addStyleTag({ content: css })
      .catch(() => {});
  }
};

const shot = async (name) => {
  await warmPaper();
  await page.screenshot({ path: path.join(outDir, name) });
};

try {
  await page.goto(`${base}/library`, { waitUntil: 'domcontentloaded' });
  await page.locator('[aria-label="Your Library"]').waitFor({ state: 'visible' });
  const importButton = page
    .locator('[aria-label="Bookshelf"]')
    .getByRole('button', { name: 'Import Books', exact: true });
  await importButton.click();
  await page.locator('.menu-container').getByRole('menuitem', { name: 'From Local File' }).waitFor();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator('.menu-container').getByRole('menuitem', { name: 'From Local File' }).click();
  await (await chooserPromise).setFiles(epub);
  await page.locator('[aria-label="Bookshelf"] div[role="button"]').first().waitFor();
  await page.locator('[aria-label="Bookshelf"] div[role="button"]').first().click();
  await page.waitForURL(/\/reader/);
  await page.locator('.foliate-viewer').first().waitFor({ state: 'visible' });

  const sidebar = () => page.locator('[role="navigation"][aria-label="Sidebar"]');
  const openSidebar = async () => {
    if (await sidebar().isVisible().catch(() => false)) return;
    const viewer = page.locator('.foliate-viewer').first();
    const box = await viewer.boundingBox();
    if (box) await page.mouse.click(box.x + box.width / 2, box.y + 6);
    const button = page.getByRole('button', { name: 'Toggle Sidebar' }).first();
    await button.click({ timeout: 8000 });
    await sidebar().waitFor({ state: 'visible', timeout: 8000 });
  };
  await openSidebar();
  const toc = sidebar().locator('[aria-label="TOC"]');
  if ((await toc.getAttribute('aria-pressed')) !== 'true') await toc.click();
  const chapters = page.locator('.toc-list [role="treeitem"]');
  await chapters.first().waitFor();
  const chapterCount = await chapters.count();
  const target = chapters.nth(Math.min(4, chapterCount - 1));
  await target.click();
  await page
    .waitForFunction(() => !document.body.innerText.includes('1 / 112'), null, { timeout: 8000 })
    .catch(() => {});
  await page.waitForTimeout(800);
  if (await sidebar().isVisible()) {
    await page.getByRole('button', { name: 'Toggle Sidebar' }).first().click();
  }

  const selectText = async () => {
    const viewport = page.viewportSize();
    const iframes = page.locator('.foliate-viewer iframe');
    let frame = null;
    for (let attempt = 0; attempt < 30 && !frame; attempt += 1) {
      const count = await iframes.count();
      for (let i = 0; i < count; i += 1) {
        const paragraphs = iframes.nth(i).contentFrame().locator('p');
        const paragraphCount = await paragraphs.count().catch(() => 0);
        for (let j = 0; j < Math.min(paragraphCount, 30); j += 1) {
          const box = await paragraphs.nth(j).boundingBox().catch(() => null);
          if (
            box &&
            box.width > 120 &&
            box.height > 16 &&
            box.x < viewport.width &&
            box.y < viewport.height &&
            box.x + box.width > 0 &&
            box.y + box.height > 0
          ) {
            frame = iframes.nth(i).contentFrame();
            break;
          }
        }
        if (frame) break;
      }
      if (!frame) await page.waitForTimeout(200);
    }
    if (!frame) throw new Error('нет видимого текста');
    await frame.locator('body').evaluate(() => {
      const paragraphs = Array.from(document.querySelectorAll('p'));
      const target = paragraphs.find((p) => (p.textContent ?? '').trim().length > 60);
      if (!target) throw new Error('нет абзаца');
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      let textNode = walker.nextNode();
      while (textNode && (textNode.textContent ?? '').trim().length < 20) textNode = walker.nextNode();
      if (!textNode) throw new Error('нет текстового узла');
      const length = textNode.textContent?.length ?? 0;
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, Math.min(length, 90));
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
      document.dispatchEvent(
        new PointerEvent('pointerup', {
          clientX: rect.left + Math.min(20, rect.width / 2),
          clientY: rect.top + rect.height / 2,
          bubbles: true,
          pointerType: 'mouse',
        }),
      );
    });
    await page.locator('.selection-popup').waitFor({ state: 'visible' });
    const bar = page.locator('.selection-buttons');
    await bar.evaluate((node) => {
      node.scrollLeft = node.scrollWidth;
    });
  };

  await selectText();
  await page.getByRole('button', { name: 'Мудрец', exact: true }).click();
  await page.locator('[data-testid="mudrec-composer"][data-source="menu"]').waitFor();
  await page.locator('[data-command-id="explain_simple"]').hover();
  await page.waitForTimeout(400);
  await shot('mudrec-menu.png');

  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.locator('[data-testid="mudrec-composer"]').waitFor({ state: 'hidden' });
  await page.keyboard.press('Control+Shift+KeyK');
  await page.locator('[data-testid="mudrec-composer"][data-source="palette"]').waitFor();
  await page.locator('[data-command-id="deepen"]').hover();
  await page.waitForTimeout(300);
  await shot('mudrec-palette.png');

  await page.getByPlaceholder('Моя мысль, если есть').fill('Хочу понять эту фразу проще.');
  await page.getByPlaceholder('Теги через запятую').fill('алиса, смысл');
  await page.locator('[data-command-id="explain_simple"]').click();
  await page.locator('[data-testid="mudrec-composer"]').waitFor({ state: 'hidden' });

  await selectText();
  await page.getByRole('button', { name: 'Мудрец', exact: true }).click();
  await page.locator('[data-command-id="diary"]').click();
  await page.locator('[data-testid="mudrec-composer"]').waitFor({ state: 'hidden' });

  await openSidebar();
  const tab = sidebar().locator('[aria-label="Мудрец"]');
  if ((await tab.getAttribute('aria-pressed')) !== 'true') await tab.click();
  await page.locator('[data-testid="mudrec-panel"]').waitFor();
  await page.getByText('жду ответ…').waitFor();
  await page.getByText('ответ', { exact: true }).waitFor();
  await page.waitForTimeout(400);
  await shot('mudrec-panel.png');
  console.log('shots ok');
} catch (error) {
  await shot('mudrec-failure.png').catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
