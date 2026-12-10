import { type Page } from '@playwright/test';
// 测试配置给所有 @playwright/test 启动参数加了 --no-proxy-server，WebKit 不接受它。
import { webkit } from 'playwright-core';
import { test, expect, openEditor, openAppearance, setSource } from './fixtures';

const ARTICLE = `# 长图导出

第一段正文，用来验证长图里的中文排版与预览一致。

## 小标题

- 列表第一项
- 列表第二项

> 引用块也要出现在长图里。

\`\`\`ts
const answer: number = 42;
\`\`\`

| 列 A | 列 B |
| --- | --- |
| 值 1 | 值 2 |
`;

test.beforeEach(async ({ page }) => {
  await openEditor(page);
  await setSource(page, ARTICLE);
});

test('长图弹窗按预览排版渲染海报，首个标题升格为海报标题', async ({ page }) => {
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();

  const headLayout = await page.evaluate(() => {
    const hint = document.querySelector('.longimg-modal-hint')!.getBoundingClientRect();
    const stage = document.querySelector('.longimg-stage-wrap')!.getBoundingClientRect();
    return { hintBottom: hint.bottom, hintHeight: hint.height, stageTop: stage.top };
  });
  expect(headLayout.hintBottom).toBeLessThanOrEqual(headLayout.stageTop);
  expect(headLayout.hintHeight).toBeLessThan(25);

  const poster = page.locator('.longimg-poster');
  await expect(poster).toBeVisible();
  await expect(poster.locator('.longimg-title')).toHaveText('长图导出');
  await expect(poster.locator('.longimg-brand')).toHaveText('墨笺 Markdown');
  await expect(poster.locator('.longimg-meta')).toHaveText(/^\d+ 字 · \d{4}-\d{2}-\d{2}$/);
  // 正文保留其余结构，但不再重复渲染已升格的 h1
  await expect(poster.locator('.longimg-prose h1')).toHaveCount(0);
  await expect(poster.locator('.longimg-prose h2')).toHaveText('小标题');
  await expect(poster.locator('.longimg-prose li')).toHaveCount(2);
  await expect(poster.locator('.longimg-prose blockquote')).toBeVisible();

  // 排版与预览同源：正文字体栈就是阅读字体
  const previewFont = await page.locator('.md-preview').evaluate((el) => getComputedStyle(el).fontFamily);
  const posterFont = await poster.locator('.longimg-prose').evaluate((el) => getComputedStyle(el).fontFamily);
  expect(posterFont).toBe(previewFont);
});

test('长图预览跟随当前阅读纸张颜色', async ({ page }) => {
  await openAppearance(page);
  await page.locator('.paper-dot[data-paper="green"]').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).toHaveAttribute('data-paper', 'green');
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();

  const colors = await page.evaluate(() => ({
    preview: getComputedStyle(document.querySelector('.md-preview')!).backgroundColor,
    poster: getComputedStyle(document.querySelector('.longimg-poster')!).backgroundColor,
    snapshot: (document.querySelector('.longimg-poster') as HTMLElement).style.getPropertyValue('--paper-bg')
  }));

  expect(colors.preview).toBe('rgb(192, 237, 198)');
  expect(colors.poster).toBe(colors.preview);
  expect(colors.snapshot).toBe('#c0edc6');
});

test('划词工具条可把选中内容单独生成图片', async ({ page }) => {
  await page.locator('.md-preview').evaluate((preview) => {
    const items = preview.querySelectorAll('li');
    const range = document.createRange();
    range.setStart(items[0], 0);
    range.setEnd(items[1], items[1].childNodes.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    preview.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
  });
  await expect(page.locator('.selection-toolbar')).toBeVisible();

  await page.locator('.selection-image-entry').click();

  const poster = page.locator('.longimg-poster');
  await expect(poster).toBeVisible();
  await expect(poster).toContainText('列表第一项');
  await expect(poster).toContainText('列表第二项');
  await expect(poster.locator('.longimg-prose > ul > li')).toHaveCount(2);
  await expect(poster).not.toContainText('引用块也要出现在长图里');
  await expect(poster.locator('.longimg-title')).toHaveText('欢迎');
});

test('选中段落生成图片时，批注以思考卡片跟在对应内容下方', async ({ page }) => {
  await setSource(page, '# 批注定位\n\n批注之前。需要批注的关键句。批注之后还要继续阅读。');
  const selectFirstParagraph = async (target = '') => {
    await page.locator('.md-preview p').first().evaluate((paragraph, selectedText) => {
      const range = document.createRange();
      if (selectedText) {
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        let text = walker.nextNode();
        while (text && !(text.textContent || '').includes(selectedText)) text = walker.nextNode();
        const start = text!.textContent!.indexOf(selectedText);
        range.setStart(text!, start);
        range.setEnd(text!, start + selectedText.length);
      } else {
        range.selectNodeContents(paragraph);
      }
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      paragraph.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    }, target);
    await expect(page.locator('.selection-toolbar')).toBeVisible();
  };

  await selectFirstParagraph('需要批注的关键句。');
  await page.getByRole('button', { name: /写想法/ }).click();
  await page.locator('.comment-note-input').first().fill('这里的关键不是记住答案，而是留下自己的判断。');
  await expect(page.locator('.md-preview [data-comment-id]')).toHaveCount(1);

  await selectFirstParagraph();
  await page.locator('.selection-image-entry').click();

  const card = page.locator('.longimg-poster .longimg-comment-card');
  await expect(page.locator('.longimg-poster [data-comment-id]')).toHaveCount(1);
  await expect(card).toHaveCount(1);
  await expect(card.locator('.longimg-comment-label')).toHaveText('我的批注 · 01');
  await expect(card.locator('.longimg-comment-note'))
    .toHaveText('这里的关键不是记住答案，而是留下自己的判断。');
  const placement = await page.locator('.longimg-prose').evaluate((prose) => {
    const mark = prose.querySelector('[data-comment-id]')!.getBoundingClientRect();
    const note = prose.querySelector('.longimg-comment-card')!.getBoundingClientRect();
    const style = getComputedStyle(prose.querySelector('.longimg-comment-card')!);
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
    let suffix = walker.nextNode();
    while (suffix && !(suffix.textContent || '').includes('批注之后')) suffix = walker.nextNode();
    const suffixRange = document.createRange();
    suffixRange.selectNodeContents(suffix!);
    return {
      markBottom: mark.bottom,
      noteTop: note.top,
      noteBottom: note.bottom,
      suffixTop: suffixRange.getBoundingClientRect().top,
      sameFlow: note.parentElement?.parentElement === mark.parentElement,
      fontSize: parseFloat(style.fontSize)
    };
  });
  expect(placement.noteTop).toBeGreaterThanOrEqual(placement.markBottom);
  expect(placement.suffixTop).toBeGreaterThanOrEqual(placement.noteBottom);
  expect(placement.sameFlow).toBe(true);
  expect(placement.fontSize).toBeLessThan(22);

  await page.locator('.longimg-mark-toggle').click();
  await expect(page.locator('.longimg-poster .longimg-comment-card')).toHaveCount(0);
});

test('静态长图里表格与代码块折行，不靠横向滚动', async ({ page }) => {
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();

  const overflow = await page.locator('.longimg-poster .longimg-prose').evaluate((prose) => {
    const table = prose.querySelector('table') as HTMLElement;
    const pre = prose.querySelector('pre') as HTMLElement;
    return {
      table: table.scrollWidth - table.clientWidth,
      pre: pre.scrollWidth - pre.clientWidth,
      preWrap: getComputedStyle(pre).whiteSpace
    };
  });

  expect(overflow.table).toBeLessThanOrEqual(1);
  expect(overflow.pre).toBeLessThanOrEqual(1);
  expect(overflow.preWrap).toBe('pre-wrap');
});

test('静态长图保留 LaTeX 公式排版', async ({ page }) => {
  await setSource(page, '# 运动记录\n\n速度 $7\\text{ km/h}$，跑了 $3.5\\text{ 公里}$。');
  await expect(page.locator('.md-preview .katex').first()).toBeVisible();
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();

  const formula = page.locator('.longimg-poster .katex').first();
  await expect(formula).toBeVisible();
  await expect(formula.locator('annotation')).toHaveText('7\\text{ km/h}');
});

test('静态长图里的 Mermaid 多行连线文案保持完整可见', async ({ page }) => {
  await setSource(page, `\`\`\`mermaid
flowchart LR
  A[用例] -->|派生任务与<br/>断言能力| B[执行器]
\`\`\``);
  await expect(page.locator('.md-preview g.edgeLabel foreignObject').filter({ hasText: '派生任务与' })).toBeVisible();
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();

  const label = page.locator('.longimg-poster g.edgeLabel foreignObject').filter({ hasText: '派生任务与' });
  await expect(label).toBeVisible();
  await expect(label).toContainText('断言能力');
  await expect(label).toHaveCSS('overflow', 'visible');
});

test('长图字号在弹窗内独立调节，手机档默认 48px 且不改变编辑器字号', async ({ page }) => {
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  const poster = page.locator('.longimg-poster');
  await expect(poster).toHaveCSS('width', '900px');
  await expect(poster).toHaveCSS('font-size', '22px');
  await expect(page.locator('.longimg-crop-toggle')).toBeHidden();
  const marks = page.locator('.longimg-modal-head .longimg-mark-toggle');
  await expect(marks).toBeVisible();
  await expect(marks).toHaveAttribute('role', 'switch');
  await expect(marks).toHaveAttribute('aria-checked', 'true');

  await page.locator('[data-longimg-width="phone"]').click();

  await expect(page.locator('.longimg-poster')).toHaveCSS('width', '1080px');
  await expect(page.locator('.longimg-poster')).toHaveCSS('font-size', '48px');
  await expect(page.locator('.longimg-font-value')).toHaveText('48px');
  await expect(page.locator('.font-size-value')).toHaveText('16px');
  await page.getByRole('button', { name: '增大图片字号' }).click();
  await expect(page.locator('.longimg-poster')).toHaveCSS('font-size', '50px');
  await expect(page.locator('.longimg-font-value')).toHaveText('50px');
  await expect(page.locator('.font-size-value')).toHaveText('16px');
  await expect(page.locator('[data-longimg-width="phone"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.longimg-crop-toggle')).toBeVisible();
});

test('手机长图使用更舒展的左右页边距，标准档保持原版心', async ({ page }) => {
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  await expect(page.locator('.longimg-poster')).toHaveCSS('padding-left', '48px');
  await expect(page.locator('.longimg-poster')).toHaveCSS('padding-right', '48px');

  await page.locator('[data-longimg-width="phone"]').click();
  await expect(page.locator('.longimg-poster')).toHaveCSS('padding-left', '120px');
  await expect(page.locator('.longimg-poster')).toHaveCSS('padding-right', '120px');
});

test('手机长图在 48px 字号下每行最多容纳 17 个汉字或标点', async ({ page }) => {
  const text = '天地玄黄，宇宙洪荒。日月盈昃，辰宿列张。寒来暑往，秋收冬藏。';
  await setSource(page, '# 字符行宽测试\n\n' + text);
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  await page.locator('[data-longimg-width="phone"]').click();

  const lineLengths = await page.locator('.longimg-prose p').evaluate((paragraph) => {
    const node = paragraph.firstChild!;
    const lines = new Map<number, number>();
    for (let index = 0; index < (node.textContent || '').length; index += 1) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const top = Math.round(range.getBoundingClientRect().top);
      lines.set(top, (lines.get(top) || 0) + 1);
    }
    return [...lines.values()];
  });

  expect(Math.max(...lineLengths)).toBeLessThanOrEqual(17);
  expect(lineLengths[0]).toBeGreaterThanOrEqual(16);
});

test('手机长图页脚只保留简短品牌，品牌与文件名都保持单行', async ({ page }) => {
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  await page.locator('[data-longimg-width="phone"]').click();

  const footer = page.locator('.longimg-foot');
  await expect(footer.locator('span').first()).toHaveText('墨笺 Markdown');
  const lines = await footer.locator('span').evaluateAll((spans) => spans.map((span) => {
    const style = getComputedStyle(span);
    return span.getBoundingClientRect().height / parseFloat(style.lineHeight);
  }));
  expect(lines.every((count) => count <= 1.1)).toBe(true);
});

test('手机分页把长文保存为多张一屏尺寸图片', async ({ page }) => {
  const sections = Array.from({ length: 14 }, (_, index) =>
    `## 第 ${index + 1} 节\n\n这是用于手机分页验证的一段正文。内容需要保持清晰易读，并在安全位置换页。`
  ).join('\n\n');
  await setSource(page, '# 手机分页测试\n\n' + sections);
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  await page.locator('[data-longimg-width="phone"]').click();
  await page.locator('.longimg-crop-toggle').click();

  await expect(page.locator('[data-longimg-width="phone"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.longimg-crop-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.longimg-save')).toHaveText('下载多图');
  const previews = page.locator('.longimg-page-preview');
  expect(await previews.count()).toBeGreaterThan(1);
  await expect(previews.first()).toHaveCSS('width', '1080px');
  await expect(previews.first()).toHaveCSS('height', '1440px');
  const pageTopInsets = await previews.locator('.longimg-page-viewport').evaluateAll((viewports) =>
    viewports.slice(0, 2).map((viewport) => parseFloat((viewport as HTMLElement).style.top))
  );
  expect(pageTopInsets).toEqual([40, 88]);
  const firstPageNumber = previews.first().locator('.longimg-page-number');
  await expect(firstPageNumber).toContainText('1 /');
  await expect(firstPageNumber).toHaveCSS('font-size', '24px');
  const pageNumberGap = await previews.first().evaluate((preview) => {
    const viewport = preview.querySelector('.longimg-page-viewport')!.getBoundingClientRect();
    const pageNumber = preview.querySelector('.longimg-page-number')!.getBoundingClientRect();
    const scale = preview.getBoundingClientRect().width / (preview as HTMLElement).offsetWidth;
    return (pageNumber.top - viewport.bottom) / scale;
  });
  expect(pageNumberGap).toBeGreaterThanOrEqual(20);
  const splitLines = await previews.evaluateAll((pageNodes) => pageNodes.flatMap((page, pageIndex) => {
    const viewport = page.querySelector('.longimg-page-viewport')!;
    const boundary = viewport.getBoundingClientRect();
    const walker = document.createTreeWalker(viewport, NodeFilter.SHOW_TEXT);
    const broken: string[] = [];
    let node = walker.nextNode();
    while (node) {
      if ((node.nodeValue || '').trim()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of Array.from(range.getClientRects())) {
          const crossesTop = rect.top < boundary.top - 0.5 && rect.bottom > boundary.top + 0.5;
          const crossesBottom = rect.top < boundary.bottom - 0.5 && rect.bottom > boundary.bottom + 0.5;
          if (crossesTop || crossesBottom) broken.push(`${pageIndex + 1}:${node.nodeValue}`);
        }
      }
      node = walker.nextNode();
    }
    return broken;
  }));
  expect(splitLines).toEqual([]);

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.locator('.longimg-save').click()
  ]);
  await expect(page.locator('.save-status-toast')).toContainText('已保存手机分页图片', { timeout: 60_000 });

  expect(download.suggestedFilename()).toMatch(/-手机分页\.zip$/);
  const path = await download.path();
  const { readFileSync } = await import('node:fs');
  const zip = readFileSync(path!);
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  expect(zip.toString('utf8')).toMatch(/-01\.png/);
  expect(zip.toString('utf8')).toMatch(/-02\.png/);
});

test('下载的手机分页图片包含右下角页码', async ({ page }) => {
  const sections = Array.from({ length: 12 }, (_, index) =>
    `## 第 ${index + 1} 节\n\n这是用于验证导出页码的一段正文。`
  ).join('\n\n');
  await setSource(page, '# 导出页码测试\n\n' + sections);
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  await page.locator('[data-longimg-width="phone"]').click();
  await page.locator('.longimg-crop-toggle').click();
  await page.evaluate(() => {
    const calls: string[] = [];
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      calls.push(String(text));
      return original.call(this, text, ...args);
    };
    (window as typeof window & { __longImagePageNumbers?: string[] }).__longImagePageNumbers = calls;
  });

  const pageCount = await page.locator('.longimg-page-preview').count();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.locator('.longimg-save').click()
  ]);
  await download.path();

  const drawn = await page.evaluate(() =>
    (window as typeof window & { __longImagePageNumbers?: string[] }).__longImagePageNumbers || []
  );
  expect(drawn).toEqual(Array.from({ length: pageCount }, (_, index) => `${index + 1} / ${pageCount}`));
});

test('大字号下长段落不会被整体推到下一页，第一页保持充分利用', async ({ page }) => {
  const longParagraph = Array.from({ length: 60 }, () => '这是一段需要在行间智能分页的正文内容。').join('');
  await setSource(page, '# 分页利用率\n\n## 长段落标题\n\n' + longParagraph + '\n\n## 下一节\n\n结尾。');
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  await page.locator('[data-longimg-width="phone"]').click();
  await page.locator('.longimg-crop-toggle').click();

  const firstViewportHeight = await page.locator('.longimg-page-viewport').first()
    .evaluate((viewport) => parseFloat((viewport as HTMLElement).style.height));
  expect(firstViewportHeight).toBeGreaterThan(1200);
});

test('下载长图产出与海报同宽的 PNG', async ({ page }) => {
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  await expect(page.locator('.longimg-poster')).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.locator('.longimg-save').click()
  ]);

  expect(download.suggestedFilename()).toMatch(/^长图导出-\d{4}-\d{2}-\d{2}\.png$/);
  const path = await download.path();
  expect(path).toBeTruthy();

  // PNG 文件头里前 8 字节是签名，之后 IHDR 带宽高：标准宽度 900 × 2 倍输出
  const { readFileSync } = await import('node:fs');
  const buffer = readFileSync(path!);
  expect(buffer.subarray(1, 4).toString('ascii')).toBe('PNG');
  expect(buffer.readUInt32BE(16)).toBe(1800);
  expect(buffer.readUInt32BE(20)).toBeGreaterThan(1000);
  const ink = await pngInkBounds(page, path!);
  // 标准档左右页边距 48px，2 倍输出后正文从约 96px 铺到对侧，并在页脚前结束
  expect(ink.minX).toBeGreaterThan(70);
  expect(ink.minX).toBeLessThan(160);
  expect(ink.maxX).toBeGreaterThan(1600);
  expect(ink.maxY).toBeGreaterThan(ink.height * 0.85);

  // 生成完成后弹窗自动收起
  await expect(page.locator('.longimg-overlay')).toBeHidden();
});

async function pngInkBounds(page: Page, filePath: string) {
  const { readFileSync } = await import('node:fs');
  const src = 'data:image/png;base64,' + readFileSync(filePath).toString('base64');
  return page.evaluate(async (url) => {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('png'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('canvas');
    context.drawImage(image, 0, 0);
    const { width, height } = canvas;
    const data = context.getImageData(0, 0, width, height).data;
    const background = [data[0], data[1], data[2]];
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        const offset = (y * width + x) * 4;
        const diff = Math.abs(data[offset] - background[0])
          + Math.abs(data[offset + 1] - background[1])
          + Math.abs(data[offset + 2] - background[2]);
        if (diff <= 24) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    return { width, height, minX, minY, maxX, maxY };
  }, src);
}

function expectLongImageFillsFrame(ink: { width: number; height: number; minX: number; minY: number; maxX: number; maxY: number }) {
  // 手机档左右页边距 120 CSS px。修之前 WebKit 不放大，正文从 x=120 画到大约 x=960，
  // 右边和下边各空出一半；放大后页边距约为 240，正文铺到对侧并在页脚后结束。
  expect(ink.width).toBe(2160);
  expect(ink.minX).toBeGreaterThan(180);
  expect(ink.minX).toBeLessThan(320);
  expect(ink.minY).toBeGreaterThan(90);
  expect(ink.maxX).toBeGreaterThan(ink.width - 400);
  expect(ink.maxY).toBeGreaterThan(ink.height * 0.85);
}

test.describe('手机视口导出长图', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true
  });

  test('手机宽度的长图贴合正文，不在右侧和下方留出半张空白', async ({ page }) => {
    await openMobileEditor(page);
    await setSource(page, ARTICLE);
    const path = await downloadPhoneLongImage(page);
    expectLongImageFillsFrame(await pngInkBounds(page, path));
  });
});

test('WebKit 手机端导出的长图贴合正文', async () => {
  let browser;
  try {
    browser = await webkit.launch({ args: [] });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Executable doesn't exist|Host system is missing dependencies/.test(message)) test.skip(true, message);
    throw error;
  }
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN'
  });
  const page = await context.newPage();
  try {
    await page.route(
      (url) => url.hostname !== 'localhost' && url.hostname !== '127.0.0.1',
      (route) => route.abort()
    );
    await openMobileEditor(page);
    await setSource(page, ARTICLE);
    const path = await downloadPhoneLongImage(page);
    expectLongImageFillsFrame(await pngInkBounds(page, path));
  } finally {
    await browser.close();
  }
});

async function openMobileEditor(page: Page) {
  await page.goto('/#editor');
  await expect.poll(async () => {
    if (await page.locator('.md-source').isVisible()) return 'source';
    if (await page.locator('.md-preview h1').first().isVisible()) return 'preview';
    return '';
  }).not.toBe('');
  if (!(await page.locator('.md-source').isVisible())) {
    await page.locator('.mobile-reading-nav button').last().click();
  }
  await expect(page.locator('.md-source')).toBeVisible();
}

async function downloadPhoneLongImage(page: Page) {
  const editorExport = page.getByRole('button', { name: '导出', exact: true });
  if (await editorExport.isVisible()) {
    await editorExport.click();
  } else {
    await page.locator('.app-header .mobile-menu-toggle').click();
    await page.locator('[data-mobile-action="export"]').click();
  }
  await page.locator('.mobile-export-primary button').filter({ hasText: '长图' }).click();
  await page.locator('[data-longimg-width="phone"]').click();
  await expect(page.locator('.longimg-poster')).toHaveClass(/is-phone/);
  await expect(page.locator('.longimg-save')).toBeEnabled();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.locator('.longimg-save').click()
  ]);
  const path = await download.path();
  expect(path).toBeTruthy();
  return path!;
}

test('关掉「含划线批注」后长图不带划线痕迹', async ({ page }) => {
  // 用真实鼠标手势在预览里划选一段，浮出划词工具条后打一条马克笔
  const paragraph = page.locator('.md-preview p').first();
  const box = (await paragraph.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + Math.min(box.width - 4, 160), box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.selection-toolbar')).toBeVisible();
  await page.getByRole('button', { name: /马克笔/ }).click();
  await expect(page.locator('.md-preview [data-comment-id]')).toHaveCount(1);

  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出长图', exact: true }).click();
  await expect(page.locator('.longimg-poster [data-comment-id]')).toHaveCount(1);

  await page.locator('.longimg-mark-toggle').click();

  await expect(page.locator('.longimg-poster [data-comment-id]')).toHaveCount(0);
  // 文字本身留在长图里，去掉的只是划线
  await expect(page.locator('.longimg-poster .longimg-prose p').first())
    .toContainText('第一段正文');
});
