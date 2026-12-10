import { t } from './i18n.ts';
// 「保存长图」的纯逻辑：尺寸档位、倍率选择、切片规划、样式抽取。
// 这里不碰真实 DOM 渲染，只做可预测的计算与字符串处理，便于单测直接调用
// （见 tests/unit/longImageComposer.test.ts）；渲染与交互在 longImageMethods.ts。

export interface LongImagePreset {
  id: string;
  label: string;
  /** 长图总宽度（CSS px），左右内边距由样式表统一给 */
  width: number;
  hint: string;
}

// 两档就够：手机档用更宽的社交平台版心，避免长图按高度等比展示时两侧留白过大；
// 标准档与沉浸式阅读版心一致。
// 再多一档就变成「让用户逐像素纠结」，与设计规范第 5 条相悖。
export const LONG_IMAGE_PRESETS: LongImagePreset[] = [
  { id: 'phone', get label() { return t("手机"); }, width: 1080, get hint() { return t("宽版心，适合小红书等手机竖屏分享"); } },
  { id: 'standard', get label() { return t("标准"); }, width: 900, get hint() { return t("与沉浸式阅读版心一致"); } }
];

export const DEFAULT_LONG_IMAGE_PRESET = 'standard';
export const LONG_IMAGE_FONT_MIN = 18;
export const LONG_IMAGE_FONT_MAX = 72;
export const LONG_IMAGE_FONT_STEP = 2;

export function longImagePreset(id: string): LongImagePreset {
  return LONG_IMAGE_PRESETS.find((preset) => preset.id === id)
    || LONG_IMAGE_PRESETS.find((preset) => preset.id === DEFAULT_LONG_IMAGE_PRESET)!;
}

export function longImageWidth(id: string): number {
  return longImagePreset(id).width;
}

export function longImageFontSize(presetId: string, value: unknown): number {
  const fallback = presetId === 'phone' ? 48 : 22;
  const size = Number(value) || fallback;
  return Math.max(LONG_IMAGE_FONT_MIN, Math.min(LONG_IMAGE_FONT_MAX, size));
}

// 浏览器画布既限单边也限总面积，取值保守一档：Chrome 单边上限更高，
// 但接近上限时 toBlob 容易直接返回 null，留出余量比压榨极限值得。
export const CANVAS_LIMITS = { maxSide: 32000, maxArea: 268435456 };

// 只用能被切片高度整除的倍率，切点才会落在整数设备像素上，拼接不出缝。
export const LONG_IMAGE_SCALES = [2, 1.5, 1];

/** 选一个不超出画布上限的最大倍率；返回 0 表示这张图无论如何都画不出来。 */
export function pickLongImageScale(
  width: number,
  height: number,
  limits = CANVAS_LIMITS
): number {
  if (!(width > 0) || !(height > 0)) return 0;
  return LONG_IMAGE_SCALES.find((scale) => {
    const w = width * scale;
    const h = height * scale;
    return w <= limits.maxSide && h <= limits.maxSide && w * h <= limits.maxArea;
  }) || 0;
}

/** 单张切片的设备像素高度上限：太高的 SVG 光栅化会失败，太低则重复排版次数变多。 */
export const TILE_DEVICE_HEIGHT = 12000;

export interface LongImageTile {
  /** 该片在整张海报中的起始位置（CSS px） */
  top: number;
  /** 该片高度（CSS px） */
  height: number;
}

export interface ProtectedImageRange {
  top: number;
  bottom: number;
}

/**
 * 按固定手机屏高规划裁切点；切点落入图片、表格等保护区时，退到该区顶部，
 * 让完整内容从下一页开始。单个元素本身高过整页时无法无损避开，只能正常切分。
 */
export function planSafeImagePages(
  height: number,
  pageHeight: number,
  protectedRanges: ProtectedImageRange[] = [],
  continuationPageHeight = pageHeight
): LongImageTile[] {
  const total = Math.max(1, height);
  const firstSize = Math.max(1, pageHeight);
  const nextSize = Math.max(1, continuationPageHeight);
  const maxSize = Math.max(firstSize, nextSize);
  // 高过整页的段落或媒体本来就无法完整保留；先排除它，避免切点被迫退到元素顶部，
  // 同时保留元素内部更细的文字行保护区用于寻找真正安全的行间切点。
  const ranges = mergeProtectedRanges(
    protectedRanges.filter((range) => range.bottom - range.top <= maxSize),
    total
  );
  const pages: LongImageTile[] = [];
  let top = 0;
  while (top < total) {
    const size = pages.length ? nextSize : firstSize;
    let bottom = Math.min(top + size, total);
    const crossing = ranges.find((range) => range.top < bottom && range.bottom > bottom
      && range.bottom - range.top <= size);
    if (crossing && crossing.top > top + Math.min(120, size * 0.15)) bottom = crossing.top;
    if (bottom <= top) bottom = Math.min(top + size, total);
    pages.push({ top, height: bottom - top });
    top = bottom;
  }
  return pages;
}

function mergeProtectedRanges(ranges: ProtectedImageRange[], total: number): ProtectedImageRange[] {
  const sorted = ranges
    .map((range) => ({ top: Math.max(0, range.top), bottom: Math.min(total, range.bottom) }))
    .filter((range) => range.bottom > range.top)
    .sort((a, b) => a.top - b.top);
  const merged: ProtectedImageRange[] = [];
  sorted.forEach((range) => {
    const last = merged[merged.length - 1];
    if (last && range.top <= last.bottom) last.bottom = Math.max(last.bottom, range.bottom);
    else merged.push({ ...range });
  });
  return merged;
}

export interface ZipEntry {
  name: string;
  data: Blob | Uint8Array;
}

/** 无压缩 ZIP：PNG 本身已压缩，再 deflate 只会增加耗时；单包下载也不会触发多文件拦截。 */
export async function buildStoredZip(files: ZipEntry[]): Promise<Blob> {
  const encoder = new TextEncoder();
  const entries = await Promise.all(files.map(async (file) => {
    const bytes = file.data instanceof Uint8Array
      ? file.data
      : new Uint8Array(await file.data.arrayBuffer());
    return { name: encoder.encode(file.name), bytes, crc: crc32(bytes), offset: 0 };
  }));
  const localParts: BlobPart[] = [];
  let offset = 0;
  entries.forEach((entry) => {
    entry.offset = offset;
    const header = zipLocalHeader(entry.name.length, entry.bytes.length, entry.crc);
    localParts.push(toArrayBuffer(header), toArrayBuffer(entry.name), toArrayBuffer(entry.bytes));
    offset += header.length + entry.name.length + entry.bytes.length;
  });
  const centralOffset = offset;
  const centralParts: BlobPart[] = [];
  entries.forEach((entry) => {
    const header = zipCentralHeader(entry.name.length, entry.bytes.length, entry.crc, entry.offset);
    centralParts.push(toArrayBuffer(header), toArrayBuffer(entry.name));
    offset += header.length + entry.name.length;
  });
  const end = zipEndHeader(entries.length, offset - centralOffset, centralOffset);
  return new Blob([...localParts, ...centralParts, toArrayBuffer(end)], { type: 'application/zip' });
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function zipLocalHeader(nameLength: number, size: number, crc: number): Uint8Array {
  const bytes = new Uint8Array(30);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true); // UTF-8 文件名
  view.setUint32(14, crc, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, nameLength, true);
  return bytes;
}

function zipCentralHeader(nameLength: number, size: number, crc: number, offset: number): Uint8Array {
  const bytes = new Uint8Array(46);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint32(16, crc, true);
  view.setUint32(20, size, true);
  view.setUint32(24, size, true);
  view.setUint16(28, nameLength, true);
  view.setUint32(42, offset, true);
  return bytes;
}

function zipEndHeader(count: number, size: number, offset: number): Uint8Array {
  const bytes = new Uint8Array(22);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, count, true);
  view.setUint16(10, count, true);
  view.setUint32(12, size, true);
  view.setUint32(16, offset, true);
  return bytes;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface LongImageTileSvgOptions {
  /** 海报宽度（CSS px） */
  width: number;
  scale: number;
  /** 该片在整张海报中的起始位置（CSS px） */
  top: number;
  /** 该片高度（CSS px） */
  height: number;
  css: string;
  markup: string;
}

function svgLength(value: number): string {
  if (Object.is(value, -0)) return '0';
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 1000) / 1000);
}

/**
 * 一片切片的 SVG。viewBox 用 CSS 像素，width/height 用输出像素，
 * 文字按输出分辨率光栅化，而不是先画小图再放大。
 *
 * 切片位移必须写在 SVG 的 g 上，不能写进 foreignObject 里的 CSS transform。
 * WebKit 光栅化 SVG 图片时，会忽略 viewBox 对「带 CSS transform 的 foreignObject」
 * 的放大，正文以 1 CSS 像素画进输出位图的左上角，手机长图就只占左上四分之一。
 */
export function longImageTileSvg(options: LongImageTileSvgOptions): string {
  const scale = options.scale;
  const top = options.top || 0;
  const widthPx = Math.round(options.width * scale);
  const heightPx = Math.ceil(options.height * scale);
  const viewHeight = heightPx / scale;
  const frame = top
    ? { open: '<g transform="translate(0,' + svgLength(-top) + ')">', close: '</g>', height: top + viewHeight }
    : { open: '', close: '', height: viewHeight };
  const css = String(options.css || '').replace(/\]\]>/g, '');
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + svgLength(widthPx) + '" height="' + svgLength(heightPx)
    + '" viewBox="0 0 ' + svgLength(options.width) + ' ' + svgLength(viewHeight) + '">'
    + frame.open
    + '<foreignObject x="0" y="0" width="' + svgLength(options.width) + '" height="' + svgLength(frame.height) + '">'
    + '<div xmlns="http://www.w3.org/1999/xhtml" style="width:' + svgLength(options.width) + 'px">'
    + '<style><![CDATA[' + css + ']]></style>'
    + (options.markup || '')
    + '</div></foreignObject>'
    + frame.close
    + '</svg>';
}

export function planLongImageTiles(
  height: number,
  scale: number,
  tileDeviceHeight = TILE_DEVICE_HEIGHT
): LongImageTile[] {
  const total = Math.max(height, 1);
  const step = tileDeviceHeight / (scale || 1);
  const tiles: LongImageTile[] = [];
  for (let top = 0; top < total; top += step) {
    tiles.push({ top, height: Math.min(step, total - top) });
  }
  return tiles.length ? tiles : [{ top: 0, height: total }];
}

export function longImageDate(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
}

/** 由标题与日期生成下载文件名；剔除文件系统不接受的字符。 */
export function longImageFileName(title: string, date: string): string {
  const base = String(title || '')
    .replace(/\.md$/i, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || t("长图");
  return base + '-' + date + '.png';
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

// 海报要用到的样式：正文排版（.md-preview / .mermaid-rendered）与海报自身
// （.longimg-poster / .longimg-prose）。弹窗外壳（.longimg-modal…）不进长图。
const POSTER_SELECTOR = /\.md-preview|\.mermaid-rendered|\.katex|\.longimg-poster|\.longimg-prose/;

type StyleRuleVisitor = (rule: { selectorText: string; style: CSSStyleDeclaration }) => void;

// 只收普通样式规则：@media 一律跳过（静态长图不需要响应式断点，
// 带上反而会按 SVG 视口宽度错误命中移动端布局），@keyframes / @font-face 同理。
function forEachStyleRule(sheets: ArrayLike<CSSStyleSheet> | null | undefined, visit: StyleRuleVisitor): void {
  for (const sheet of Array.from(sheets || [])) {
    let rules: ArrayLike<CSSRule> | null = null;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // 跨源样式表读 cssRules 会抛，跳过即可
    }
    for (const rule of Array.from(rules || [])) {
      const candidate = rule as unknown as { selectorText?: string; style?: CSSStyleDeclaration };
      if (candidate.selectorText && candidate.style) {
        visit({ selectorText: candidate.selectorText, style: candidate.style });
      }
    }
  }
}

/** 抄一份预览排版规则，选择器改写到海报上，页面预览与 SVG 栅格共用同一份。 */
export function extractPosterCss(sheets: ArrayLike<CSSStyleSheet> | null | undefined): string {
  const chunks: string[] = [];
  forEachStyleRule(sheets, (rule) => {
    if (!POSTER_SELECTOR.test(rule.selectorText)) return;
    const selector = rule.selectorText.replace(/\.md-preview\b/g, '.longimg-prose');
    const body = rule.style.cssText;
    if (body) chunks.push(selector + '{' + body + '}');
  });
  return chunks.join('\n');
}

/** 收集样式表里声明过的全部 CSS 变量名，用于把当前主题/纸色落定成字面值。 */
export function collectCssVariableNames(sheets: ArrayLike<CSSStyleSheet> | null | undefined): string[] {
  const names = new Set<string>();
  forEachStyleRule(sheets, (rule) => {
    const style = rule.style;
    for (let index = 0; index < style.length; index += 1) {
      const name = style.item(index);
      if (name && name.startsWith('--')) names.add(name);
    }
  });
  return [...names];
}

export function cssVariableBlock(
  selector: string,
  names: string[],
  read: (name: string) => string
): string {
  const declarations = names
    .map((name) => {
      const value = read(name);
      return value ? name + ':' + value + ';' : '';
    })
    .join('');
  return declarations ? selector + '{' + declarations + '}' : '';
}
